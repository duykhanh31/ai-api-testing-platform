import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { validateSuiteContracts, validateTestCaseContract } from './contractValidator.ts';
import { buildSkillBoundedPrompt } from './skillLoader.ts';
import type {
  AiProvider,
  DependencyFootprint,
  ExecutionStep,
  FieldConstraint,
  HttpMethod,
  IstqbCoverageReport,
  IstqbOperationObligations,
  IstqbTechnique,
  OperationTouchpoint,
  ParsedOperation,
  PrerequisiteRecipe,
  QaReviewFinding,
  QaReviewReport,
  SpecRecord,
  SrsCoverageReport,
  SrsRequirement,
  TestAssertion,
  TestCase,
  TestCategory,
  VariableExtraction,
} from '../../../shared/types.ts';

export function computeOperationSchemaHash(op: ParsedOperation): string {
  const canonical = JSON.stringify({
    operationId: op.operationId,
    method: op.method,
    path: op.path,
    pathParams: op.pathParams,
    queryParams: op.queryParams,
    requestBodySchema: op.requestBodySchema ?? null,
    bodyFields: op.bodyFields,
    disallowAdditionalProperties: op.disallowAdditionalProperties,
    responseStatuses: op.responseStatuses,
    responseSchemas: op.responseSchemas,
    authHeader: op.authHeader ?? null,
    stateHints: op.stateHints,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

const CAT_SHORT: Record<TestCategory, string> = {
  POSITIVE: 'POS',
  NEGATIVE: 'NEG',
  BOUNDARY: 'BND',
  STATEFUL: 'STF',
  SECURITY: 'SEC',
};

export function toTemplatedPath(openApiPath: string): string {
  // Collapse any over-wrapped {{{var}}} to {{var}}, then wrap single-braced OpenAPI {param} only
  return openApiPath
    .replace(/\{\{+\s*([^{}]+?)\s*\}\}+/g, '{{$1}}')
    .replace(/(?<!\{)\{([^{}]+)\}(?!\})/g, '{{$1}}');
}

export function sanitizeAiPathOverride(opPath: string, rawOverride?: string): string {
  const defaultTemplated = toTemplatedPath(opPath);
  if (!rawOverride || typeof rawOverride !== 'string') return defaultTemplated;

  let cleaned = rawOverride.trim();
  if (!cleaned) return defaultTemplated;

  // Strip accidental {{baseUrl}} or scheme://host prefix injected by LLM
  cleaned = cleaned.replace(/^\{\{\s*baseUrl\s*\}\}/i, '');
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      cleaned = u.pathname + u.search;
    } catch {
      return defaultTemplated;
    }
  }

  const qIdx = cleaned.indexOf('?');
  const pathPart = (qIdx >= 0 ? cleaned.slice(0, qIdx) : cleaned).replace(/["'`]+/g, '');
  const rawQuery = qIdx >= 0 ? cleaned.slice(qIdx) : '';
  const queryPart = rawQuery.replace(/(%22|["'`])/gi, '');

  const expectedSegs = opPath.split('/').filter(Boolean);
  const actualSegs = pathPart.split('/').filter(Boolean);

  // Repair bare single-value ID override (e.g. "1" or "/1" for "/api/v1/Activities/{id}")
  const paramSegIndices = expectedSegs
    .map((seg, idx) => (/^\{[^}]+\}$/.test(seg) ? idx : -1))
    .filter((idx) => idx >= 0);

  if (actualSegs.length === 1 && paramSegIndices.length === 1 && expectedSegs.length > 1) {
    const repaired = [...expectedSegs];
    repaired[paramSegIndices[0]] = actualSegs[0];
    return toTemplatedPath('/' + repaired.join('/') + queryPart);
  }

  if (actualSegs.length !== expectedSegs.length) {
    return defaultTemplated + queryPart;
  }
  for (let i = 0; i < expectedSegs.length; i += 1) {
    const exp = expectedSegs[i];
    if (!/^\{[^}]+\}$/.test(exp) && exp.toLowerCase() !== actualSegs[i].toLowerCase()) {
      return defaultTemplated + queryPart;
    }
  }

  return toTemplatedPath('/' + actualSegs.join('/') + queryPart);
}

function isIdFieldName(name: string, format?: string): boolean {
  return format === 'uuid' || /id$/i.test(name) || /^id[A-Z]/.test(name);
}

function extractPathParamNames(pathTemplate: string): string[] {
  const matches = pathTemplate.matchAll(/\{\{?([a-zA-Z0-9_]+)\}?\}/g);
  return Array.from(new Set(Array.from(matches, (m) => m[1]).filter((n) => !n.startsWith('$'))));
}

function synthesizeFromRawSchema(raw: Record<string, unknown> | undefined, fieldName: string): unknown {
  if (!raw || typeof raw !== 'object') return 'test_val';
  const t =
    typeof raw.type === 'string'
      ? raw.type
      : raw.properties
        ? 'object'
        : raw.items
          ? 'array'
          : 'string';
  const fc: FieldConstraint = {
    name: fieldName,
    in: 'body',
    type: t,
    required: false,
    format: typeof raw.format === 'string' ? raw.format : undefined,
    enum: Array.isArray(raw.enum) ? raw.enum : undefined,
    example: raw.example,
    minimum: typeof raw.minimum === 'number' ? raw.minimum : undefined,
    maximum: typeof raw.maximum === 'number' ? raw.maximum : undefined,
    minLength: typeof raw.minLength === 'number' ? raw.minLength : undefined,
    maxLength: typeof raw.maxLength === 'number' ? raw.maxLength : undefined,
    itemsSchema:
      t === 'array' && raw.items && typeof raw.items === 'object'
        ? (raw.items as Record<string, unknown>)
        : undefined,
    propertiesSchema:
      t === 'object' && raw.properties && typeof raw.properties === 'object'
        ? (raw.properties as Record<string, Record<string, unknown>>)
        : undefined,
  };
  return synthesizeTypedLiteral(fc);
}

function synthesizeTypedLiteral(field?: FieldConstraint): unknown {
  if (!field) return 1;
  if (field.constValue !== undefined) return field.constValue;
  if (Array.isArray(field.enum) && field.enum.length > 0) return field.enum[0];
  const lower = field.name.toLowerCase();
  if (
    field.example !== undefined &&
    field.example !== null &&
    field.format !== 'email' &&
    !lower.includes('email') &&
    !lower.includes('password') &&
    !isIdFieldName(field.name, field.format)
  ) {
    return field.example;
  }
  if (field.type === 'array') {
    const singularName = field.name.replace(/s$/i, '') || 'item';
    return [synthesizeFromRawSchema(field.itemsSchema, singularName)];
  }
  if (field.type === 'object') {
    const out: Record<string, unknown> = {};
    if (field.propertiesSchema) {
      for (const [k, s] of Object.entries(field.propertiesSchema).slice(0, 3)) {
        out[k] = synthesizeFromRawSchema(s, k);
      }
    }
    return out;
  }
  if (field.format === 'uuid') return '{{$randomUuid}}';
  if (field.format === 'email' || lower.includes('email')) return '{{$uniqueEmail}}';
  if (field.format === 'date-time') return '2026-12-12T12:00:00Z';
  if (field.format === 'date') return '2026-12-12';
  if (field.format === 'uri' || field.format === 'url' || lower.includes('url') || lower.includes('uri')) {
    return 'https://example.com/resource';
  }
  if (field.type === 'integer' || field.type === 'number') {
    const min =
      field.minimum !== undefined
        ? field.minimum
        : field.exclusiveMinimum !== undefined
          ? Math.floor(field.exclusiveMinimum) + 1
          : 1;
    const max = field.maximum !== undefined ? field.maximum : min + 10;
    const candidate = min <= 2 && max >= 2 ? 2 : min;
    return field.type === 'integer' ? Math.trunc(candidate) : candidate;
  }
  if (field.type === 'boolean') return true;
  if (lower === 'newpassword' || lower === 'new_password') return 'NewPass1234';
  if (lower.includes('password')) return 'Pass123456';
  if (lower.includes('username')) return 'user_{{$runId}}';
  if (lower === 'sku') return 'SKU-{{$runId}}';
  if (lower === 'slug') return 'slug-{{$runId}}';
  if (lower === 'code') return 'CODE-{{$runId}}';
  if (lower.includes('address')) return '123 Nguyen Hue, District 1, HCMC';
  if (lower.includes('name')) return 'Test User';
  if (lower.includes('phone')) return '0901234567';
  if (lower.includes('title')) return 'Automated Test Title';
  if (lower.includes('description')) return 'Automated contract test description';

  const minLen = field.minLength ?? 1;
  const base = 'test_val';
  if (base.length >= minLen && (!field.maxLength || base.length <= field.maxLength)) {
    return base;
  }
  return 'a'.repeat(Math.max(1, minLen));
}

export function synthesizeValidFieldValue(field: FieldConstraint): unknown {
  if (field.constValue !== undefined) return field.constValue;
  if (Array.isArray(field.enum) && field.enum.length > 0) return field.enum[0];
  if (field.type === 'array' || field.type === 'object') {
    return synthesizeTypedLiteral(field);
  }
  if (field.format === 'uuid' || isIdFieldName(field.name)) {
    return `{{${field.name}}}`;
  }
  return synthesizeTypedLiteral(field);
}

function pickSuccessStatus(op: ParsedOperation): number {
  if (op.responseStatuses.includes('201')) return 201;
  if (op.responseStatuses.includes('200')) return 200;
  const any2xx = op.responseStatuses.find((s) => /^2\d\d$/.test(s));
  return any2xx ? Number(any2xx) : 200;
}

function buildDefaultHeaders(
  op: ParsedOperation,
  includeAuth = false,
): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  if (op.requestContentType && !op.requestContentType.includes('json')) {
    headers['Content-Type'] = op.requestContentType;
  }
  if (includeAuth && op.authHeader) {
    headers[op.authHeader.headerName] = op.authHeader.valueTemplate;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function buildValidBody(
  op: ParsedOperation,
): Record<string, unknown> | unknown[] | string | undefined {
  if (
    op.requestContentType &&
    !op.requestContentType.includes('json') &&
    !op.requestContentType.includes('x-www-form-urlencoded')
  ) {
    return 'BINARY_TEST_PAYLOAD';
  }
  const isCollectionPost = op.method === 'POST' && op.pathParams.length === 0;
  const has201 = op.responseStatuses.includes('201');
  const linkedFieldNames = new Set(op.candidateLinks.map((l) => l.paramName.toLowerCase()));

  if (op.bodyFields.length === 0) {
    if (op.requestBodySchema?.type === 'array') {
      const items = op.requestBodySchema.items as Record<string, unknown> | undefined;
      const itemProps = (items?.properties ?? {}) as Record<string, Record<string, unknown>>;
      if (Object.keys(itemProps).length > 0) {
        const sampleItem: Record<string, unknown> = {};
        for (const [k, s] of Object.entries(itemProps).slice(0, 4)) {
          sampleItem[k] = k.toLowerCase() === 'id' ? 1 : synthesizeFromRawSchema(s, k);
        }
        return [sampleItem];
      }
      return [];
    }
    return undefined;
  }
  const body: Record<string, unknown> = {};
  const hasAnyRequired = op.bodyFields.some((f) => f.required);
  for (const field of op.bodyFields) {
    const lowerName = field.name.toLowerCase();
    const isSelfPrimaryKey = isCollectionPost && lowerName === 'id';
    if (isSelfPrimaryKey) {
      if (!has201 && (field.type === 'integer' || field.type === 'number')) {
        body[field.name] = '{{$randomInt}}';
      } else if (field.required) {
        body[field.name] = synthesizeTypedLiteral(field);
      }
      continue;
    }

    const isLinked = linkedFieldNames.has(lowerName);
    if (field.required || isLinked || (!hasAnyRequired && Object.keys(body).length < 4) || op.bodyFields.length <= 3) {
      body[field.name] = synthesizeValidFieldValue(field);
    }
  }
  return body;
}

function inferExtractionsForOperation(op: ParsedOperation): VariableExtraction[] {
  const extractions: VariableExtraction[] = [];
  const isCollectionPost = op.method === 'POST' && op.pathParams.length === 0;
  const inputParamNames = new Set(
    [...op.pathParams.map((p) => p.name), ...op.bodyFields.map((f) => f.name)].map((n) =>
      n.toLowerCase(),
    ),
  );

  for (const status of ['201', '200']) {
    const schema = op.responseSchemas[status];
    if (!schema) continue;

    if (schema.type === 'array' && schema.items && typeof schema.items === 'object') {
      const itemProps = ((schema.items as Record<string, unknown>).properties ?? {}) as Record<string, unknown>;
      for (const itemKey of Object.keys(itemProps)) {
        if (isIdFieldName(itemKey)) {
          extractions.push({ variableName: itemKey, jsonPath: `$[0].${itemKey}` });
        }
      }
      if (extractions.length > 0) break;
    }

    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const topLevelIds = Object.keys(props).filter((k) => isIdFieldName(k));

    if (topLevelIds.length > 0) {
      // Extract newly produced entity IDs (also allow collection POSTs whose DTO includes optional "id")
      for (const key of topLevelIds) {
        if (!inputParamNames.has(key.toLowerCase()) || (isCollectionPost && key.toLowerCase() === 'id')) {
          extractions.push({ variableName: key, jsonPath: `$.${key}` });
        }
      }
      if (extractions.length > 0) break;
    }

    // Collection list or single-entity envelope wrapper (e.g. { items: [...] } or { data: { id: "..." } })
    for (const [wrapKey, wrapVal] of Object.entries(props)) {
      if (wrapVal?.type === 'array' && wrapVal.items && typeof wrapVal.items === 'object') {
        const itemProps = ((wrapVal.items as Record<string, unknown>).properties ?? {}) as Record<string, unknown>;
        for (const itemKey of Object.keys(itemProps)) {
          if (isIdFieldName(itemKey)) {
            extractions.push({ variableName: itemKey, jsonPath: `$.${wrapKey}[0].${itemKey}` });
          }
        }
      } else if (
        (wrapVal?.type === 'object' || wrapVal?.properties) &&
        wrapVal.properties &&
        typeof wrapVal.properties === 'object'
      ) {
        const subProps = wrapVal.properties as Record<string, unknown>;
        for (const subKey of Object.keys(subProps)) {
          if (isIdFieldName(subKey)) {
            extractions.push({ variableName: subKey, jsonPath: `$.${wrapKey}.${subKey}` });
          }
        }
      }
    }
    if (extractions.length > 0) break;
  }
  return extractions;
}

const TOKEN_FIELD_NAMES = ['token', 'access_token', 'accessToken', 'jwt', 'id_token'];

interface AuthFlowSpec {
  registerOp?: ParsedOperation;
  loginOp: ParsedOperation;
  tokenJsonPath: string;
  accountCleanupOp?: ParsedOperation;
}

function findTokenJsonPathInSchema(schema?: Record<string, unknown>): string | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const tName of TOKEN_FIELD_NAMES) {
    const matchKey = Object.keys(props).find((k) => k.toLowerCase() === tName.toLowerCase());
    if (matchKey) return `$.${matchKey}`;
  }
  for (const [wrapKey, wrapVal] of Object.entries(props)) {
    if (
      (wrapVal?.type === 'object' || wrapVal?.properties) &&
      wrapVal.properties &&
      typeof wrapVal.properties === 'object'
    ) {
      const subProps = wrapVal.properties as Record<string, unknown>;
      for (const tName of TOKEN_FIELD_NAMES) {
        const matchKey = Object.keys(subProps).find((k) => k.toLowerCase() === tName.toLowerCase());
        if (matchKey) return `$.${wrapKey}.${matchKey}`;
      }
    }
  }
  return undefined;
}

function discoverAuthFlow(spec: SpecRecord): AuthFlowSpec | null {
  const hasProtectedOps = spec.operations.some((o) => Boolean(o.authHeader));
  if (!hasProtectedOps) return null;

  let loginOp: ParsedOperation | undefined;
  let tokenJsonPath: string | undefined;

  for (const op of spec.operations) {
    if (op.method !== 'POST' || op.pathParams.length > 0 || op.authHeader) continue;
    if (/verify|reset|forgot|refresh|logout/i.test(op.path)) continue;
    if (!/\b(login|signin|sign-in|token|authenticate)\b/i.test(op.path)) continue;

    for (const status of ['200', '201']) {
      const foundPath = findTokenJsonPathInSchema(op.responseSchemas[status]);
      if (foundPath) {
        loginOp = op;
        tokenJsonPath = foundPath;
        break;
      }
    }
    if (loginOp) break;
  }

  if (!loginOp || !tokenJsonPath) return null;

  const registerOp = spec.operations.find((op) => {
    if (op.method !== 'POST' || op.pathParams.length > 0 || op.authHeader) return false;
    if (op.operationId === loginOp!.operationId) return false;
    const hasPassword = op.bodyFields.some((f) => f.name.toLowerCase().includes('password'));
    const hasIdentity = op.bodyFields.some((f) => /email|user/i.test(f.name));
    if (!hasPassword || !hasIdentity) return false;
    return /\b(register|signup|sign-up|users?)\b/i.test(op.path);
  });

  const accountCleanupOp = spec.operations.find(
    (op) =>
      op.method === 'DELETE' &&
      op.pathParams.length === 0 &&
      Boolean(op.authHeader) &&
      /delete-account|users?\/me/i.test(op.path),
  );

  return { registerOp, loginOp, tokenJsonPath, accountCleanupOp };
}

function makeStepFromOperation(
  op: ParsedOperation,
  labelPrefix = 'Setup',
  includeAuth = false,
): ExecutionStep {
  const expectedStatus = pickSuccessStatus(op);
  return {
    id: `step_${op.operationId}_${crypto.randomUUID().slice(0, 6)}`,
    label: `${labelPrefix}: ${op.summary || op.operationId}`,
    operationId: op.operationId,
    method: op.method,
    path: toTemplatedPath(op.path),
    headers: buildDefaultHeaders(op, includeAuth),
    body: buildValidBody(op),
    expectedStatus,
    extractions: inferExtractionsForOperation(op),
  };
}

function findCleanupOperation(
  entityIdName: string,
  creatorPath: string,
  allOps: ParsedOperation[],
): ParsedOperation | undefined {
  const cleanCreator = creatorPath.replace(/\/+$/, '').toLowerCase();
  return allOps.find((candidate) => {
    const p = candidate.path.toLowerCase();
    if (!p.startsWith(cleanCreator + '/')) return false;
    const hasParam = candidate.pathParams.some((pp) => pp.name.toLowerCase() === entityIdName.toLowerCase());
    if (!hasParam) return false;
    return candidate.method === 'DELETE' || (candidate.method === 'POST' && p.endsWith('/cancel'));
  });
}

export function synthesizePrerequisiteRecipes(spec: SpecRecord): PrerequisiteRecipe[] {
  const opMap = new Map<string, ParsedOperation>(spec.operations.map((o) => [o.operationId, o]));
  const authFlow = discoverAuthFlow(spec);
  const hasAuthFlow = Boolean(authFlow);

  function resolveStepsForOp(
    targetOp: ParsedOperation,
    visited = new Set<string>(),
  ): ExecutionStep[] {
    if (visited.has(targetOp.operationId)) return [];
    const nextVisited = new Set(visited);
    nextVisited.add(targetOp.operationId);

    const orderedOps: ParsedOperation[] = [];
    const addedIds = new Set<string>();
    const requestedExtractions = new Map<string, VariableExtraction[]>();

    const registerExtraction = (opId: string, ext: VariableExtraction) => {
      const list = requestedExtractions.get(opId) ?? [];
      if (!list.some((e) => e.variableName === ext.variableName)) {
        list.push(ext);
        requestedExtractions.set(opId, list);
      }
    };

    const pushUniqueOp = (opToAdd: ParsedOperation) => {
      if (addedIds.has(opToAdd.operationId) || opToAdd.operationId === targetOp.operationId) return;
      for (const preStep of resolveStepsForOp(opToAdd, nextVisited)) {
        const preOp = preStep.operationId ? opMap.get(preStep.operationId) : undefined;
        if (preOp) {
          for (const ex of preStep.extractions) registerExtraction(preOp.operationId, ex);
          if (!addedIds.has(preOp.operationId)) {
            addedIds.add(preOp.operationId);
            orderedOps.push(preOp);
          }
        }
      }
      if (!addedIds.has(opToAdd.operationId)) {
        addedIds.add(opToAdd.operationId);
        orderedOps.push(opToAdd);
      }
    };

    // Automatic Register -> Login -> {{authToken}} prerequisite chain for secured endpoints & login itself
    if (authFlow) {
      const isLoginOrForgot =
        targetOp.operationId === authFlow.loginOp.operationId ||
        (!targetOp.authHeader &&
          targetOp.method === 'POST' &&
          /forgot-password/i.test(targetOp.path));

      if (isLoginOrForgot && authFlow.registerOp) {
        pushUniqueOp(authFlow.registerOp);
      } else if (targetOp.authHeader) {
        if (authFlow.registerOp) {
          pushUniqueOp(authFlow.registerOp);
        }
        registerExtraction(authFlow.loginOp.operationId, {
          variableName: 'authToken',
          jsonPath: authFlow.tokenJsonPath,
        });
        pushUniqueOp(authFlow.loginOp);
      }
    }

    for (const link of targetOp.candidateLinks) {
      const producer = opMap.get(link.sourceOperationId);
      if (!producer) continue;
      registerExtraction(producer.operationId, {
        variableName: link.paramName,
        jsonPath: link.responseJsonPath,
      });
      pushUniqueOp(producer);

      // General state-transition rule: if producer creates an empty container (e.g. "zero items" / "empty")
      // and targetOp description requires "nonempty" / "items" or mentions a sub-resource mutator on producer.path,
      // include the sub-resource PUT/POST mutator (and its own prerequisites).
      const needsPopulatedState =
        /\b(nonempty|non-empty|items)\b/i.test(targetOp.description) ||
        /\b(zero items|empty)\b/i.test(producer.description);

      if (needsPopulatedState && targetOp.hasConflict409) {
        const basePrefix = producer.path.replace(/\/+$/, '') + `/`;
        const mutator = spec.operations.find(
          (cand) =>
            cand.operationId !== targetOp.operationId &&
            cand.operationId !== producer.operationId &&
            (cand.method === 'PUT' || cand.method === 'POST') &&
            cand.path.startsWith(basePrefix) &&
            !cand.path.endsWith('/cancel'),
        );
        if (mutator) {
          pushUniqueOp(mutator);
        }
      }
    }

    return orderedOps.map((o) => {
      const step = makeStepFromOperation(o, 'Setup', hasAuthFlow);
      const requiredExts = requestedExtractions.get(o.operationId) ?? [];
      for (const reqExt of requiredExts) {
        if (!step.extractions.some((e) => e.variableName === reqExt.variableName)) {
          step.extractions.push(reqExt);
        }
      }
      return step;
    });
  }

  return spec.operations.map((op) => {
    const steps = sanitizeSetupSteps(resolveStepsForOp(op), opMap, op);
    const teardownSteps: ExecutionStep[] = [];

    // Discover cleanup operations for entities created either in setup or by target op itself
    const producedEntities: { varName: string; creatorPath: string }[] = [];
    for (const st of steps) {
      const stOp = st.operationId ? opMap.get(st.operationId) : undefined;
      if (stOp && stOp.method === 'POST') {
        for (const ex of st.extractions) {
          producedEntities.push({ varName: ex.variableName, creatorPath: stOp.path });
        }
      }
    }
    if (op.method === 'POST' && !op.path.endsWith('/cancel')) {
      for (const ex of inferExtractionsForOperation(op)) {
        producedEntities.push({ varName: ex.variableName, creatorPath: op.path });
      }
    }

    const addedCleanups = new Set<string>();
    for (const ent of producedEntities) {
      const cleanupOp = findCleanupOperation(ent.varName, ent.creatorPath, spec.operations);
      if (cleanupOp && cleanupOp.operationId !== op.operationId && !addedCleanups.has(cleanupOp.operationId)) {
        addedCleanups.add(cleanupOp.operationId);
        teardownSteps.push({
          ...makeStepFromOperation(cleanupOp, 'Teardown', hasAuthFlow),
          extractions: [],
        });
      }
    }

    if (
      authFlow?.accountCleanupOp &&
      steps.some((s) => s.extractions.some((e) => e.variableName === 'authToken')) &&
      op.operationId !== authFlow.accountCleanupOp.operationId &&
      !/logout/i.test(op.path)
    ) {
      teardownSteps.push({
        ...makeStepFromOperation(authFlow.accountCleanupOp, 'Teardown', true),
        extractions: [],
      });
    }

    return {
      id: `rcp_${spec.id}_${op.operationId}`,
      specId: spec.id,
      operationId: op.operationId,
      versionLabel: spec.versionLabel,
      name: `${op.operationId} (${spec.versionLabel} Setup Recipe)`,
      description:
        steps.length === 0
          ? 'No upstream prerequisites required.'
          : `Auto-synthesized ${steps.length}-step state-aware setup chain: ${steps.map((s) => s.operationId).join(' -> ')}`,
      steps,
      teardownSteps,
      source: 'SCHEMA',
      verifiedStatus: 'UNVERIFIED',
    };
  });
}

export interface ZeroCostAiCallOptions {
  apiKey?: string;
  apiKeys?: string[];
  model?: string;
  provider?: AiProvider;
  openAiBaseUrl?: string;
  openAiApiKey?: string;
  openAiModel?: string;
  timeoutMs?: number;
  validateResponse?: (items: unknown[]) => void;
  cacheKey?: string;
  operationHash?: string;
  forceRefreshAi?: boolean;
  cacheLookup?: (cacheKey: string) => { responseJson: string; modelUsed: string } | undefined;
  cacheSave?: (cacheKey: string, operationHash: string, responseJson: string, modelUsed: string) => void;
}

const FREE_TIER_GEMINI_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
] as const;

async function callOpenAiCompatibleJson(
  baseUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
  timeoutMs: number,
): Promise<string> {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: model || 'llama-3.3-70b-versatile',
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'Return strictly valid JSON. Wrap array responses inside {"items": [...]} if required by json_object mode.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!resp.ok) {
      throw new Error(`OpenAI-compatible HTTP ${resp.status}`);
    }
    const payload = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content?.trim() || '[]';
    const parsed = JSON.parse(content);
    return Array.isArray(parsed) ? content : JSON.stringify(parsed?.items ?? parsed?.tests ?? parsed);
  } finally {
    clearTimeout(timer);
  }
}

function resolveProviders(options: ZeroCostAiCallOptions) {
  const keys = options.apiKeys ?? (options.apiKey !== undefined
    ? [options.apiKey]
    : [process.env.GEMINI_API_KEY, ...(process.env.GEMINI_API_KEYS ?? '').split(/[\r\n,;]+/)]);
  return {
    keys: [...new Set(keys.map(key => key?.trim()).filter((key): key is string => Boolean(key)))],
    openAiBaseUrl: (options.openAiBaseUrl ?? process.env.OPENAI_COMPAT_BASE_URL ?? '').trim(),
    openAiApiKey: (options.openAiApiKey ?? process.env.OPENAI_COMPAT_API_KEY ?? '').trim(),
    openAiModel: (options.openAiModel ?? process.env.OPENAI_COMPAT_MODEL)?.trim() || 'llama-3.3-70b-versatile',
  };
}

export async function runZeroCostAiStructuredJson(
  prompt: string,
  schema: Record<string, unknown>,
  options: ZeroCostAiCallOptions = {},
): Promise<{ text: string; modelUsed: string; cached: boolean }> {
  const timeoutMs = options.timeoutMs ?? 25000;

  function validateResponse(text: string) {
    const parsed: unknown = JSON.parse(text);
    if (schema.type === 'object') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected an AI response object.');
      }
      options.validateResponse?.(parsed as unknown as unknown[]);
      return;
    }
    if (!Array.isArray(parsed)) throw new Error('Expected an AI response array.');
    options.validateResponse?.(parsed);
  }

  // Ignore invalid entries written by earlier versions.
  if (!options.forceRefreshAi && options.cacheKey && options.cacheLookup) {
    const hit = options.cacheLookup(options.cacheKey);
    if (hit) {
      try {
        validateResponse(hit.responseJson);
        return { text: hit.responseJson, modelUsed: hit.modelUsed, cached: true };
      } catch {
        // Request a fresh response below.
      }
    }
  }

  const { keys, openAiBaseUrl, openAiApiKey, openAiModel } = resolveProviders(options);
  const errors: string[] = [];

  // Optional primary OpenAI-compatible provider (e.g. Local Ollama or Groq Free Tier)
  if (options.provider === 'openai-compatible' && openAiBaseUrl) {
    try {
      const text = await callOpenAiCompatibleJson(
        openAiBaseUrl,
        openAiApiKey,
        openAiModel,
        prompt,
        timeoutMs,
      );
      const label = `openai-compat:${openAiModel}`;
      validateResponse(text);
      if (options.cacheKey && options.operationHash && options.cacheSave) {
        options.cacheSave(options.cacheKey, options.operationHash, text, label);
      }
      return { text, modelUsed: label, cached: false };
    } catch (err) {
      errors.push('OpenAI-compatible request failed or returned invalid JSON.');
    }
  }

  // Layer 2: Multi-Model x Multi-Key Gemini Free-Tier Auto-Failover Pool
  const preferredModel = options.model?.trim() || 'gemini-3.5-flash-lite';
  const modelChain = Array.from(new Set<string>([preferredModel, ...FREE_TIER_GEMINI_CHAIN]));

  for (const modelName of modelChain) {
    for (let kIdx = 0; kIdx < keys.length; kIdx += 1) {
      const key = keys[kIdx];
      try {
        const ai = new GoogleGenAI({ apiKey: key });
        const interaction = await ai.interactions.create(
          {
            model: modelName,
            input: prompt,
            generation_config: { seed: 42 },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema,
            },
          },
          {
            retries: { strategy: 'none' },
            timeout_ms: timeoutMs,
          },
        );
        const text = interaction.output_text || '[]';
        validateResponse(text);
        if (options.cacheKey && options.operationHash && options.cacheSave) {
          options.cacheSave(options.cacheKey, options.operationHash, text, modelName);
        }
        return { text, modelUsed: modelName, cached: false };
      } catch (err) {
        errors.push(`${modelName}[key#${kIdx + 1}]: request failed or returned invalid JSON.`);
        // Immediately rotate on 429 quota / 503 overload / timeout without wasting retries
      }
    }
  }

  // Layer 3: Fallback to OpenAI-compatible local/free endpoint if configured
  if (options.provider !== 'openai-compatible' && openAiBaseUrl) {
    try {
      const text = await callOpenAiCompatibleJson(
        openAiBaseUrl,
        openAiApiKey,
        openAiModel,
        prompt,
        timeoutMs,
      );
      const label = `openai-compat:${openAiModel}`;
      validateResponse(text);
      if (options.cacheKey && options.operationHash && options.cacheSave) {
        options.cacheSave(options.cacheKey, options.operationHash, text, label);
      }
      return { text, modelUsed: label, cached: false };
    } catch (err) {
      errors.push('OpenAI-compatible request failed or returned invalid JSON.');
    }
  }

  throw new Error(errors[0] || 'No AI API key or OpenAI-compatible provider configured.');
}

export async function refineRecipesWithAi(
  spec: SpecRecord,
  baseRecipes: PrerequisiteRecipe[],
  options: ZeroCostAiCallOptions = {},
): Promise<{ recipes: PrerequisiteRecipe[]; usedAi: boolean; note?: string }> {
  const providers = resolveProviders(options);
  const hasAnyProvider = providers.keys.length > 0 || Boolean(providers.openAiBaseUrl);
  const statefulOps = spec.operations.filter((o) => o.hasConflict409 || o.stateHints.length > 0);
  if (!hasAnyProvider || statefulOps.length === 0) {
    return { recipes: baseRecipes, usedAi: false };
  }

  try {
    const opMap = new Map(spec.operations.map((o) => [o.operationId, o]));
    const summaryInput = statefulOps.map((o) => ({
      operationId: o.operationId,
      method: o.method,
      path: o.path,
      description: o.description,
      stateHints: o.stateHints,
      currentSetupOps:
        baseRecipes.find((r) => r.operationId === o.operationId)?.steps.map((s) => s.operationId) ?? [],
    }));
    const allOpsCatalog = spec.operations.map((o) => ({
      operationId: o.operationId,
      method: o.method,
      path: o.path,
      summary: o.summary,
    }));

    const combinedHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ summaryInput, allOpsCatalog }))
      .digest('hex')
      .slice(0, 16);

    const skillPrompt = buildSkillBoundedPrompt('qa-test-data-engineer', {
      statefulOperations: summaryInput,
      allOperationsCatalog: allOpsCatalog,
    });

    const aiRes = await runZeroCostAiStructuredJson(
      skillPrompt.prompt,
      {
        type: 'array',
        items: {
          type: 'object',
          required: ['operationId', 'missingSetupOpIds'],
          properties: {
            operationId: { type: 'string' },
            missingSetupOpIds: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        ...options,
        timeoutMs: options.timeoutMs ?? 18000,
        validateResponse: items => {
          if (!items.length || items.some(item => {
            const row = item as { operationId?: string; missingSetupOpIds?: unknown[] };
            return !row || !statefulOps.some(op => op.operationId === row.operationId) ||
              !Array.isArray(row.missingSetupOpIds) || row.missingSetupOpIds.some(id => typeof id !== 'string');
          })) throw new Error('Invalid recipe response.');
        },
        cacheKey: `recipes:${skillPrompt.skillHash}:${combinedHash}`,
        operationHash: combinedHash,
      },
    );

    const parsed = JSON.parse(aiRes.text) as Array<{ operationId: string; missingSetupOpIds: string[] }>;
    const patchMap = new Map(parsed.map((p) => [p.operationId, p.missingSetupOpIds || []]));

    const refined = baseRecipes.map((rcp) => {
      const additions = patchMap.get(rcp.operationId) || [];
      const validNewOps = additions
        .map((id) => opMap.get(id))
        .filter(
          (op): op is ParsedOperation =>
            Boolean(op) &&
            op!.operationId !== rcp.operationId &&
            !rcp.steps.some((s) => s.operationId === op!.operationId),
        );
      if (validNewOps.length === 0) {
        return patchMap.has(rcp.operationId) ? { ...rcp, source: 'HYBRID' as const } : rcp;
      }
      const extraSteps = validNewOps.map((op) => makeStepFromOperation(op, 'AI Setup'));
      const mergedSteps = [...rcp.steps, ...extraSteps];
      return {
        ...rcp,
        steps: mergedSteps,
        description: `Hybrid AI + Schema (${mergedSteps.length}-step state-aware setup): ${mergedSteps.map((s) => s.operationId).join(' -> ')}`,
        source: 'HYBRID' as const,
      };
    });

    return {
      recipes: refined,
      usedAi: true,
      note: aiRes.cached
        ? `Verified stateful Prerequisite Recipes from 0-token SHA-256 cache (${aiRes.modelUsed}).`
        : `Verified stateful Prerequisite Recipes with ${aiRes.modelUsed}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      recipes: baseRecipes,
      usedAi: false,
      note: `AI recipe check skipped (${msg}); using deterministic Schema Prerequisite Recipes.`,
    };
  }
}

function payloadPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    const path = prefix + '[]';
    return value.length ? value.flatMap((item) => payloadPaths(item, path)) : [path];
  }
  if (value && typeof value === 'object') {
    const properties = Object.entries(value);
    if (properties.length) {
      return properties.flatMap(([key, item]) => payloadPaths(item, prefix ? prefix + '.' + key : key));
    }
  }
  return prefix ? [prefix] : [];
}

export function buildDependencyFootprint(
  tc: Pick<TestCase, 'operationId' | 'setupSteps' | 'request' | 'assertions' | 'teardownSteps'>,
  spec?: SpecRecord,
): DependencyFootprint {
  const safeAssertions = Array.isArray(tc.assertions) ? tc.assertions : [];
  const safeSetup = Array.isArray(tc.setupSteps) ? tc.setupSteps : [];
  const safeTeardown = Array.isArray(tc.teardownSteps) ? tc.teardownSteps : [];
  const assertedFields = safeAssertions
    .map((a) => a.target)
    .filter((t): t is string => Boolean(t));

  const expectedStatuses: number[] = [];
  for (const a of safeAssertions) {
    if (a.type === 'STATUS_CODE' && typeof a.expected === 'number') {
      expectedStatuses.push(a.expected);
    } else if (a.type === 'STATUS_IN' && Array.isArray(a.expected)) {
      for (const code of a.expected) {
        if (typeof code === 'number') expectedStatuses.push(code);
      }
    }
  }

  const targetParams = [
    ...extractPathParamNames(tc.request.path),
    ...Object.keys(tc.request.query ?? {}),
  ];

  const targetTouchpoints: OperationTouchpoint = {
    operationId: tc.operationId,
    method: tc.request.method,
    path: spec?.operations.find((o) => o.operationId === tc.operationId)?.path || tc.request.path,
    sentFields: [...new Set(payloadPaths(tc.request.body))],
    params: Array.from(new Set(targetParams)),
    assertedResponseFields: Array.from(new Set(assertedFields)),
    expectedStatuses: Array.from(new Set(expectedStatuses)),
  };

  const mapStepToTouchpoint = (step: ExecutionStep): OperationTouchpoint => {
    const params = [
      ...extractPathParamNames(step.path),
      ...Object.keys(step.query ?? {}),
    ];
    return {
      operationId: step.operationId || `${step.method}_${step.path}`,
      method: step.method,
      path: step.path,
      sentFields: [...new Set(payloadPaths(step.body))],
      params: Array.from(new Set(params)),
      extractedPaths: step.extractions.map((e) => e.jsonPath),
      expectedStatuses: step.expectedStatus === undefined ? [] : [step.expectedStatus],
    };
  };

  return {
    targetTouchpoints,
    setupTouchpoints: safeSetup.map(mapStepToTouchpoint),
    teardownTouchpoints: safeTeardown.map(mapStepToTouchpoint),
  };
}

function buildPositiveAssertions(op: ParsedOperation): TestAssertion[] {
  const successStatus = pickSuccessStatus(op);
  const assertions: TestAssertion[] = [
    {
      id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
      type: 'STATUS_CODE',
      expected: successStatus,
      description: `HTTP status equals ${successStatus}`,
    },
  ];

  const schema = op.responseSchemas[String(successStatus)];
  if (schema && typeof schema === 'object') {
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;

    for (const reqField of required.slice(0, 6)) {
      assertions.push({
        id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
        type: 'JSON_PATH_EXISTS',
        target: `$.${reqField}`,
        description: `Response includes required field "${reqField}"`,
      });
    }

    for (const [pName, pSchema] of Object.entries(props)) {
      if (pSchema?.const !== undefined) {
        assertions.push({
          id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
          type: 'JSON_PATH_EQUALS',
          target: `$.${pName}`,
          expected: pSchema.const,
          description: `Field "${pName}" matches constant "${String(pSchema.const)}"`,
        });
      }
      if (pName === 'status' && Array.isArray(pSchema?.enum)) {
        if (op.path.endsWith('/cancel') && pSchema.enum.includes('CANCELLED')) {
          assertions.push({
            id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
            type: 'JSON_PATH_EQUALS',
            target: '$.status',
            expected: 'CANCELLED',
            description: 'Cancelled resource transitions to CANCELLED status',
          });
        } else if (op.method === 'POST' && required.includes('status') && pSchema.enum.length > 0) {
          assertions.push({
            id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
            type: 'JSON_PATH_EQUALS',
            target: '$.status',
            expected: pSchema.enum[0],
            description: `Newly created resource starts in "${String(pSchema.enum[0])}" status`,
          });
        }
      }
      if (pName === 'totalAmount' && pSchema?.exclusiveMinimum === 0) {
        assertions.push({
          id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
          type: 'JSON_PATH_GT',
          target: '$.totalAmount',
          expected: 0,
          description: 'totalAmount is strictly greater than 0',
        });
      }
    }
  }

  assertions.push({
    id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
    type: 'RESPONSE_TIME_MS_LT',
    expected: 10000,
    description: 'Response time under 10,000 ms',
  });
  return assertions;
}

function makeValidationErrorAssertion(expectedCodes: number[] = [400, 422]): TestAssertion[] {
  return [
    {
      id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
      type: 'STATUS_IN',
      expected: expectedCodes,
      description: `Validation rejected with HTTP ${expectedCodes.join(' or ')}`,
    },
  ];
}

const RUNTIME_BUILTINS = new Set(['$runId', '$uniqueEmail', '$freshEmail', '$randomUuid', '$randomInt', '$timestamp']);

function fillOrphanPlaceholders(
  node: unknown,
  providedVars: Set<string>,
  op: ParsedOperation,
): unknown {
  const resolveMissing = (key: string): unknown => {
    if (op.exampleParams && op.exampleParams[key] !== undefined) {
      return op.exampleParams[key];
    }
    const field =
      op.pathParams.find((p) => p.name === key) ??
      op.queryParams.find((q) => q.name === key) ??
      op.bodyFields.find((b) => b.name === key);
    return synthesizeTypedLiteral(field);
  };

  if (typeof node === 'string') {
    const exactMatch = node.match(/^\{\{([^}]+)\}\}$/);
    if (exactMatch) {
      const key = exactMatch[1].trim();
      if (RUNTIME_BUILTINS.has(key) || providedVars.has(key)) return node;
      return resolveMissing(key);
    }
    return node.replace(/\{\{([^}]+)\}\}/g, (raw, rawKey: string) => {
      const key = rawKey.trim();
      if (RUNTIME_BUILTINS.has(key) || providedVars.has(key)) return raw;
      return String(resolveMissing(key));
    });
  }
  if (Array.isArray(node)) {
    return node.map((item) => fillOrphanPlaceholders(item, providedVars, op));
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = fillOrphanPlaceholders(v, providedVars, op);
    }
    return out;
  }
  return node;
}

function sanitizeSetupSteps(
  steps: ExecutionStep[],
  opMap: Map<string, ParsedOperation>,
  fallbackOp: ParsedOperation,
): ExecutionStep[] {
  const stepProvided = new Set<string>();
  return steps.map((s) => {
    const stepOp = (s.operationId ? opMap.get(s.operationId) : undefined) ?? fallbackOp;
    const nextStep: ExecutionStep = {
      ...s,
      path: String(fillOrphanPlaceholders(s.path, stepProvided, stepOp)),
      query: s.query
        ? (fillOrphanPlaceholders(s.query, stepProvided, stepOp) as Record<string, string>)
        : undefined,
      body: s.body !== undefined ? fillOrphanPlaceholders(s.body, stepProvided, stepOp) : undefined,
    };
    for (const ext of s.extractions) stepProvided.add(ext.variableName);
    return nextStep;
  });
}

function canonicalizeJson(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (Array.isArray(val)) return `[${val.map(canonicalizeJson).join(',')}]`;
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(val);
}

export function buildTestCaseDedupKey(
  tc: Pick<TestCase, 'operationId' | 'omitAuthHeader' | 'request' | 'assertions'>,
): string {
  const statusAsrt = tc.assertions.find((a) => a.type === 'STATUS_CODE' || a.type === 'STATUS_IN');
  const statusSig = statusAsrt ? canonicalizeJson(statusAsrt.expected) : 'ANY';
  const normPath = tc.request.path.trim().replace(/\/+$/, '') || '/';
  return [
    tc.operationId,
    tc.request.method.toUpperCase(),
    normPath,
    canonicalizeJson(tc.request.query ?? {}),
    canonicalizeJson(tc.request.body ?? null),
    tc.omitAuthHeader ? 'NO_AUTH' : 'AUTH',
    statusSig,
  ].join('|');
}

export interface SchemaGenerationOptions {
  includeExtendedIstqb?: boolean;
  operationIds?: string[];
}

function inferDefaultIstqbTechnique(category: TestCategory): IstqbTechnique {
  if (category === 'BOUNDARY') return 'BVA';
  if (category === 'STATEFUL') return 'STATE_TRANSITION';
  if (category === 'SECURITY') return 'ERROR_GUESSING';
  return 'EP';
}

export function generateSchemaTestCases(
  spec: SpecRecord,
  recipes: PrerequisiteRecipe[],
  filterOperationIds?: string[],
  options: SchemaGenerationOptions = {},
): TestCase[] {
  const includeExtendedIstqb = Boolean(options.includeExtendedIstqb);
  const opMap = new Map<string, ParsedOperation>(spec.operations.map((o) => [o.operationId, o]));
  const recipeMap = new Map<string, PrerequisiteRecipe>(recipes.map((r) => [r.operationId, r]));
  const now = new Date().toISOString();
  const generated: TestCase[] = [];

  const targetOps = filterOperationIds?.length
    ? spec.operations.filter((o) => filterOperationIds.includes(o.operationId))
    : spec.operations;

  for (const op of targetOps) {
    const recipe = recipeMap.get(op.operationId);
    const baseSetup = recipe ? recipe.steps : [];
    const baseTeardown = recipe ? recipe.teardownSteps : [];
    const templatedPath = toTemplatedPath(op.path);
    const defaultHeaders = buildDefaultHeaders(op);
    const rawValidBody = buildValidBody(op);
    const baseBody =
      rawValidBody && typeof rawValidBody === 'object' && !Array.isArray(rawValidBody)
        ? (rawValidBody as Record<string, unknown>)
        : undefined;
    const successCode = pickSuccessStatus(op);

    const requiredQuery: Record<string, string> = {};
    for (const qp of op.queryParams.filter((q) => q.required)) {
      const val =
        op.exampleParams?.[qp.name] !== undefined
          ? op.exampleParams[qp.name]
          : qp.enum?.[0] !== undefined
            ? qp.enum[0]
            : synthesizeValidFieldValue(qp);
      requiredQuery[qp.name] = String(val);
    }

    const counters: Record<TestCategory, number> = {
      POSITIVE: 0,
      NEGATIVE: 0,
      BOUNDARY: 0,
      STATEFUL: 0,
      SECURITY: 0,
    };
    const pushCase = (
      partial: Omit<
        TestCase,
        'id' | 'specId' | 'stableId' | 'variant' | 'enabled' | 'dependencyFootprint' | 'createdAt' | 'updatedAt'
      > & { omitAuthHeader?: boolean },
    ) => {
      const { omitAuthHeader, ...restPartial } = partial;
      // Only fall back when NO setup step extracts a referenced {{var}} (preserves real setup-chain assertions for Part 02)
      const providedVars = new Set<string>();
      for (const s of restPartial.setupSteps) {
        for (const ext of s.extractions) providedVars.add(ext.variableName);
      }
      const effectiveHeaders = omitAuthHeader
        ? buildDefaultHeaders(op, false)
        : buildDefaultHeaders(op, providedVars.has('authToken'));
      const mergedHeaders =
        effectiveHeaders || restPartial.request.headers
          ? { ...effectiveHeaders, ...restPartial.request.headers }
          : undefined;
      const sanitizedRequest: TestCase['request'] = {
        ...restPartial.request,
        headers: mergedHeaders,
        path: String(fillOrphanPlaceholders(restPartial.request.path, providedVars, op)),
        query: restPartial.request.query
          ? (fillOrphanPlaceholders(restPartial.request.query, providedVars, op) as Record<string, string>)
          : undefined,
        body:
          restPartial.request.body !== undefined
            ? fillOrphanPlaceholders(restPartial.request.body, providedVars, op)
            : undefined,
      };
      const sanitizedSetupSteps = sanitizeSetupSteps(restPartial.setupSteps, opMap, op);
      const cleanPartial = {
        ...restPartial,
        setupSteps: sanitizedSetupSteps,
        istqbTechnique: restPartial.istqbTechnique ?? inferDefaultIstqbTechnique(restPartial.category),
        request: sanitizedRequest,
      };

      counters[restPartial.category] += 1;
      const seq = String(counters[restPartial.category]).padStart(3, '0');
      const stableId = `TC-${op.operationId}-${CAT_SHORT[restPartial.category]}-${seq}`;
      const tc: TestCase = {
        ...cleanPartial,
        id: `tc_${crypto.randomUUID().slice(0, 10)}`,
        specId: spec.id,
        stableId,
        variant: 'V1_ORIGINAL',
        enabled: true,
        dependencyFootprint: buildDependencyFootprint(cleanPartial, spec),
        operationSchemaHash: computeOperationSchemaHash(op),
        lifecycleStatus: 'DRAFT',
        createdAt: now,
        updatedAt: now,
      };
      generated.push(tc);
    };

    // 1. POSITIVE happy path
    pushCase({
      operationId: op.operationId,
      recipeId: recipe?.id,
      useRecipeSetup: true,
      title: `${op.summary || op.operationId} — Valid Happy Path`,
      description: `Verify ${op.method} ${op.path} succeeds (${successCode}) with dynamically provisioned prerequisites.`,
      category: 'POSITIVE',
      istqbTechnique: 'EP',
      istqbRuleId: 'ISTQB-EP-VALID',
      setupSteps: baseSetup,
      request: {
        method: op.method,
        path: templatedPath,
        query: Object.keys(requiredQuery).length > 0 ? requiredQuery : undefined,
        headers: defaultHeaders,
        body: rawValidBody,
      },
      assertions: buildPositiveAssertions(op),
      teardownSteps: baseTeardown,
      source: 'SCHEMA',
    });

    // Optional query parameter positive filter test (e.g., listProducts?sku=...)
    for (const qp of op.queryParams.filter(q => !q.required)) {
      const sampleVal =
        op.exampleParams?.[qp.name] !== undefined
          ? String(op.exampleParams[qp.name])
          : qp.enum?.[0] !== undefined
            ? String(qp.enum[0])
            : String(synthesizeValidFieldValue(qp));
      pushCase({
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup: true,
        title: `${op.summary} — With Query Param "${qp.name}"`,
        description: `Verify ${op.method} ${op.path} accepts valid query filter ${qp.name}=${sampleVal}.`,
        category: 'POSITIVE',
        istqbTechnique: 'EP',
        istqbRuleId: `ISTQB-EP-OPT-QRY:${qp.name}`,
        setupSteps: baseSetup,
        request: {
          method: op.method,
          path: templatedPath,
          query: { ...requiredQuery, [qp.name]: sampleVal },
          headers: defaultHeaders,
          body: rawValidBody,
        },
        assertions: [
          {
            id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
            type: 'STATUS_CODE',
            expected: successCode,
            description: `HTTP status equals ${successCode}`,
          },
        ],
        teardownSteps: baseTeardown,
        source: 'SCHEMA',
      });
    }

    // 2. BOUNDARY tests from numeric & string constraints
    for (const bf of op.bodyFields) {
      if ((bf.type === 'integer' || bf.type === 'number') && baseBody) {
        if (bf.minimum !== undefined) {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Minimum ${bf.name}=${bf.minimum}`,
            description: `Boundary check at minimum allowed value (${bf.name} = ${bf.minimum}).`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-NUM-MIN:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: bf.minimum },
            },
            assertions: [
              {
                id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                type: 'STATUS_CODE',
                expected: successCode,
                description: `Minimum value ${bf.minimum} accepted (${successCode})`,
              },
            ],
            teardownSteps: baseTeardown,
            source: 'SCHEMA',
          });

          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Below Minimum ${bf.name}=${bf.minimum - 1}`,
            description: `Boundary check below minimum (${bf.name} = ${bf.minimum - 1}) must be rejected.`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-NUM-BELOW-MIN:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: bf.minimum - 1 },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }

        if (bf.maximum !== undefined) {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Maximum ${bf.name}=${bf.maximum}`,
            description: `Boundary check at maximum allowed value (${bf.name} = ${bf.maximum}).`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-NUM-MAX:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: bf.maximum },
            },
            assertions: [
              {
                id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                type: 'STATUS_CODE',
                expected: successCode,
                description: `Maximum value ${bf.maximum} accepted (${successCode})`,
              },
            ],
            teardownSteps: baseTeardown,
            source: 'SCHEMA',
          });

          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Above Maximum ${bf.name}=${bf.maximum + 1}`,
            description: `Boundary check above maximum (${bf.name} = ${bf.maximum + 1}) must be rejected.`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-NUM-ABOVE-MAX:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: bf.maximum + 1 },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }
      }

      if (bf.type === 'string' && bf.format !== 'uuid' && bf.format !== 'email' && baseBody) {
        if (bf.minLength !== undefined && bf.minLength >= 1) {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Empty String ${bf.name} (len < ${bf.minLength})`,
            description: `Empty string violates minLength=${bf.minLength} on "${bf.name}".`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-STR-BELOW-MIN:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: '' },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }
        if (bf.maxLength !== undefined && bf.maxLength <= 500) {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Boundary Exceeds MaxLength ${bf.name} (${bf.maxLength + 1} chars)`,
            description: `String of length ${bf.maxLength + 1} violates maxLength=${bf.maxLength} on "${bf.name}".`,
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            istqbRuleId: `ISTQB-BVA-STR-ABOVE-MAX:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: 'X'.repeat(bf.maxLength + 1) },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }
      }
    }

    for (const qp of op.queryParams) {
      if (qp.type === 'string' && qp.maxLength !== undefined && qp.maxLength <= 500) {
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: true,
          title: `${op.summary} — Query "${qp.name}" Exceeds MaxLength (${qp.maxLength + 1})`,
          description: `Query parameter "${qp.name}" exceeding maxLength=${qp.maxLength} is rejected.`,
          category: 'BOUNDARY',
          istqbTechnique: 'BVA',
          istqbRuleId: `ISTQB-BVA-QRY-MAXLEN:${qp.name}`,
          setupSteps: baseSetup,
          request: {
            method: op.method,
            path: templatedPath,
            query: { [qp.name]: 'Q'.repeat(qp.maxLength + 1) },
          },
          assertions: makeValidationErrorAssertion(),
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }
    }

    // 3. NEGATIVE tests
    // 3a. Missing required body fields
    if (baseBody) {
      for (const bf of op.bodyFields.filter((f) => f.required)) {
        const omitBody = { ...baseBody };
        delete omitBody[bf.name];
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: true,
          title: `${op.summary} — Missing Required Field "${bf.name}"`,
          description: `Omitting required field "${bf.name}" returns validation error.`,
          category: 'NEGATIVE',
          istqbTechnique: 'DECISION_TABLE',
          istqbRuleId: `ISTQB-DT-REQ-MISSING:${bf.name}`,
          setupSteps: baseSetup,
          request: {
            method: op.method,
            path: templatedPath,
            body: omitBody,
          },
          assertions: makeValidationErrorAssertion(),
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }

      // 3b. Additional properties forbidden
      if (op.disallowAdditionalProperties) {
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: true,
          title: `${op.summary} — Reject Unexpected Extra Property`,
          description: `Schema sets additionalProperties=false; extra field must be rejected.`,
          category: 'NEGATIVE',
          istqbTechnique: 'DECISION_TABLE',
          istqbRuleId: 'ISTQB-DT-ADDPROP',
          setupSteps: baseSetup,
          request: {
            method: op.method,
            path: templatedPath,
            body: { ...baseBody, __unexpectedExtraField: 'forbidden' },
          },
          assertions: makeValidationErrorAssertion(),
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }

      // 3c. Invalid format in body (email or uuid)
      for (const bf of op.bodyFields) {
        if (bf.format === 'email') {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Malformed Email Format`,
            description: `Invalid email string on "${bf.name}" returns 422.`,
            category: 'NEGATIVE',
            istqbTechnique: 'EP',
            istqbRuleId: `ISTQB-EP-FMT-EMAIL:${bf.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: 'not-a-valid-email' },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });
        } else if (bf.format === 'uuid') {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: Boolean(op.authHeader),
            title: `${op.summary} — Malformed UUID in "${bf.name}"`,
            description: `Invalid UUID format in body field "${bf.name}" returns 422.`,
            category: 'NEGATIVE',
            istqbTechnique: 'EP',
            istqbRuleId: `ISTQB-EP-FMT-UUID:${bf.name}`,
            setupSteps: op.authHeader ? baseSetup : [],
            request: {
              method: op.method,
              path: templatedPath,
              body: { ...baseBody, [bf.name]: 'not-a-uuid' },
            },
            assertions: makeValidationErrorAssertion(),
            teardownSteps: [],
            source: 'SCHEMA',
          });

          if (op.responseStatuses.includes('404')) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: Boolean(op.authHeader),
              title: `${op.summary} — Non-existent "${bf.name}" Returns 404`,
              description: `Valid random UUID that does not exist returns HTTP 404.`,
              category: 'NEGATIVE',
              istqbTechnique: 'ERROR_GUESSING',
              istqbRuleId: `ISTQB-EG-NOTFOUND-BODY:${bf.name}`,
              setupSteps: op.authHeader ? baseSetup : [],
              request: {
                method: op.method,
                path: templatedPath,
                body: { ...baseBody, [bf.name]: '{{$randomUuid}}' },
              },
              assertions: [
                {
                  id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                  type: 'STATUS_CODE',
                  expected: 404,
                  description: 'Returns HTTP 404 Not Found',
                },
              ],
              teardownSteps: [],
              source: 'SCHEMA',
            });
          }
        }
      }
    }

    // 3d. Path parameter malformed UUID & 404 non-existent UUID
    if (op.pathParams.length > 0) {
      const firstUuidParam = op.pathParams.find((p) => p.format === 'uuid');
      if (firstUuidParam) {
        const badPath = templatedPath.replace(`{{${firstUuidParam.name}}}`, 'invalid-uuid-format');
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: true,
          title: `${op.summary} — Malformed Path UUID "${firstUuidParam.name}"`,
          description: `Non-UUID value in path parameter "${firstUuidParam.name}" returns 422.`,
          category: 'NEGATIVE',
          istqbTechnique: 'EP',
          istqbRuleId: `ISTQB-EP-PATH-UUID:${firstUuidParam.name}`,
          setupSteps: baseSetup,
          request: {
            method: op.method,
            path: badPath,
            body: baseBody,
          },
          assertions: makeValidationErrorAssertion(),
          teardownSteps: [],
          source: 'SCHEMA',
        });

        if (op.responseStatuses.includes('404')) {
          const notFoundPath = templatedPath.replace(`{{${firstUuidParam.name}}}`, '{{$randomUuid}}');
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: true,
            title: `${op.summary} — Non-existent "${firstUuidParam.name}" Returns 404`,
            description: `Random unprovisioned UUID for "${firstUuidParam.name}" returns HTTP 404.`,
            category: 'NEGATIVE',
            istqbTechnique: 'ERROR_GUESSING',
            istqbRuleId: `ISTQB-EG-NOTFOUND-PATH:${firstUuidParam.name}`,
            setupSteps: baseSetup,
            request: {
              method: op.method,
              path: notFoundPath,
              body: baseBody,
            },
            assertions: [
              {
                id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                type: 'STATUS_CODE',
                expected: 404,
                description: 'Returns HTTP 404 Not Found',
              },
            ],
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }
      }
    }

    // 3e. Stateful 409 Conflict negative tests inferred from operation semantics
    if (op.hasConflict409) {
      // Case 1: Unique email/identifier duplicate on creation
      if (op.method === 'POST' && /\bunique\b/i.test(op.description) && baseBody) {
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: false,
          title: `${op.summary} — Duplicate Unique Field Conflict (409)`,
          description: `Creating the same unique record twice in the same run triggers HTTP 409 Conflict.`,
          category: 'NEGATIVE',
          istqbTechnique: 'STATE_TRANSITION',
          istqbRuleId: 'ISTQB-ST-DUP409',
          setupSteps: [...baseSetup, makeStepFromOperation(op, 'Seed Duplicate', Boolean(op.authHeader))],
          request: {
            method: op.method,
            path: templatedPath,
            body: baseBody,
          },
          assertions: [
            {
              id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
              type: 'STATUS_CODE',
              expected: 409,
              description: 'Duplicate resource rejected with HTTP 409 Conflict',
            },
          ],
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }

      // Case 2: Empty container checkout conflict (e.g., createOrder without sub-resource mutator)
      if (/\b(nonempty|non-empty)\b/i.test(op.description) && baseSetup.length >= 2) {
        const withoutMutator = baseSetup.filter((s) => s.method === 'POST');
        if (withoutMutator.length < baseSetup.length) {
          pushCase({
            operationId: op.operationId,
            recipeId: recipe?.id,
            useRecipeSetup: false,
            title: `${op.summary} — Empty Container State Conflict (409)`,
            description: `Invoking ${op.operationId} before populating items triggers HTTP 409 Conflict.`,
            category: 'NEGATIVE',
            istqbTechnique: 'STATE_TRANSITION',
            istqbRuleId: 'ISTQB-ST-EMPTY409',
            setupSteps: withoutMutator,
            request: {
              method: op.method,
              path: templatedPath,
              body: baseBody,
            },
            assertions: [
              {
                id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                type: 'STATUS_CODE',
                expected: 409,
                description: 'Empty state rejected with HTTP 409 Conflict',
              },
            ],
            teardownSteps: [],
            source: 'SCHEMA',
          });
        }
      }

      // Case 3: Double state transition (e.g. cancelling an already-cancelled resource)
      if (op.method === 'POST' && op.path.endsWith('/cancel')) {
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: false,
          title: `${op.summary} — Repeat Cancellation State Conflict (409)`,
          description: `Repeating ${op.operationId} on an already-transitioned resource returns HTTP 409.`,
          category: 'NEGATIVE',
          istqbTechnique: 'STATE_TRANSITION',
          istqbRuleId: 'ISTQB-ST-REPEAT409',
          setupSteps: [
            ...baseSetup,
            { ...makeStepFromOperation(op, 'First Transition', Boolean(op.authHeader)), extractions: [] },
          ],
          request: {
            method: op.method,
            path: templatedPath,
          },
          assertions: [
            {
              id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
              type: 'STATUS_CODE',
              expected: 409,
              description: 'Second cancellation rejected with HTTP 409 Conflict',
            },
          ],
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }
    }

    // 4. STATEFUL tests (Idempotency & Workflow Invariants)
    if (op.method === 'PUT' && baseBody) {
      pushCase({
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup: false,
        title: `${op.summary} — Idempotency Check (Resend Same PUT Request)`,
        description: `Sending the exact same PUT payload twice keeps the resource state consistent without duplicating lines.`,
        category: 'STATEFUL',
        istqbTechnique: 'STATE_TRANSITION',
        istqbRuleId: 'ISTQB-ST-IDEMPOTENT',
        setupSteps: [
          ...baseSetup,
          { ...makeStepFromOperation(op, 'First PUT', Boolean(op.authHeader)), extractions: [] },
        ],
        request: {
          method: op.method,
          path: templatedPath,
          body: baseBody,
        },
        assertions: [
          {
            id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
            type: 'STATUS_CODE',
            expected: successCode,
            description: `Repeated PUT succeeds idempotently with HTTP ${successCode}`,
          },
        ],
        teardownSteps: baseTeardown,
        source: 'SCHEMA',
      });
    }

    // 5. SECURITY tests (Injection / Null-Byte Input Sanitization)
    const nullByteField = op.bodyFields.find(
      (f) => f.type === 'string' && f.pattern && f.pattern.includes('x00'),
    );
    if (nullByteField && baseBody) {
      pushCase({
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup: true,
        title: `${op.summary} — Reject Null-Byte Injection in "${nullByteField.name}"`,
        description: `Null-byte payload (\\u0000) in "${nullByteField.name}" must be rejected safely (422, not 500).`,
        category: 'SECURITY',
        istqbTechnique: 'ERROR_GUESSING',
        istqbRuleId: `ISTQB-EG-NULLBYTE:${nullByteField.name}`,
        setupSteps: baseSetup,
        request: {
          method: op.method,
          path: templatedPath,
          body: { ...baseBody, [nullByteField.name]: 'Admin\u0000Inject' },
        },
        assertions: makeValidationErrorAssertion(),
        teardownSteps: [],
        source: 'SCHEMA',
      });
    }

    const uuidParamForSqli = op.pathParams.find((p) => p.format === 'uuid');
    if (uuidParamForSqli) {
      const sqliPath = templatedPath
        .replace(`{{${uuidParamForSqli.name}}}`, encodeURIComponent("' OR '1'='1"))
        .replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, '{{$randomUuid}}');
      pushCase({
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup: Boolean(op.authHeader),
        title: `${op.summary} — Reject SQLi Probe in Path "${uuidParamForSqli.name}"`,
        description: `SQL injection probe in UUID path parameter "${uuidParamForSqli.name}" must be rejected cleanly with 400/422 (never 500).`,
        category: 'SECURITY',
        istqbTechnique: 'ERROR_GUESSING',
        istqbRuleId: `ISTQB-EG-SQLI:${uuidParamForSqli.name}`,
        setupSteps: op.authHeader ? baseSetup : [],
        request: {
          method: op.method,
          path: sqliPath,
          body: baseBody,
        },
        assertions: makeValidationErrorAssertion(),
        teardownSteps: [],
        source: 'SCHEMA',
      });
    }

    // 6. APPEND-ONLY EXTENDED ISTQB OBLIGATIONS (preserves 100% of baseline stableIds 001..k above)
    if (includeExtendedIstqb) {
      if (baseBody) {
        for (const bf of op.bodyFields) {
          const plainString =
            bf.type === 'string' &&
            !bf.format &&
            !bf.pattern &&
            (!Array.isArray(bf.enum) || bf.enum.length === 0) &&
            bf.constValue === undefined;
          if (plainString && bf.minLength !== undefined && bf.minLength >= 1 && bf.minLength <= 500) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: true,
              title: `${op.summary} — Boundary Exact MinLength ${bf.name} (${bf.minLength} chars)`,
              description: `Valid string at exact minLength=${bf.minLength} on "${bf.name}" is accepted.`,
              category: 'BOUNDARY',
              istqbTechnique: 'BVA',
              istqbRuleId: `ISTQB-BVA-STR-VALID-MIN:${bf.name}`,
              setupSteps: baseSetup,
              request: {
                method: op.method,
                path: templatedPath,
                query: Object.keys(requiredQuery).length > 0 ? requiredQuery : undefined,
                body: { ...baseBody, [bf.name]: 'a'.repeat(bf.minLength) },
              },
              assertions: [
                {
                  id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                  type: 'STATUS_CODE',
                  expected: successCode,
                  description: `Exact minLength=${bf.minLength} accepted (${successCode})`,
                },
              ],
              teardownSteps: baseTeardown,
              source: 'SCHEMA',
            });
          }
          if (
            plainString &&
            bf.maxLength !== undefined &&
            bf.maxLength <= 500 &&
            bf.maxLength !== bf.minLength
          ) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: true,
              title: `${op.summary} — Boundary Exact MaxLength ${bf.name} (${bf.maxLength} chars)`,
              description: `Valid string at exact maxLength=${bf.maxLength} on "${bf.name}" is accepted.`,
              category: 'BOUNDARY',
              istqbTechnique: 'BVA',
              istqbRuleId: `ISTQB-BVA-STR-VALID-MAX:${bf.name}`,
              setupSteps: baseSetup,
              request: {
                method: op.method,
                path: templatedPath,
                query: Object.keys(requiredQuery).length > 0 ? requiredQuery : undefined,
                body: { ...baseBody, [bf.name]: 'a'.repeat(bf.maxLength) },
              },
              assertions: [
                {
                  id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                  type: 'STATUS_CODE',
                  expected: successCode,
                  description: `Exact maxLength=${bf.maxLength} accepted (${successCode})`,
                },
              ],
              teardownSteps: baseTeardown,
              source: 'SCHEMA',
            });
          }

          if (Array.isArray(bf.enum) && bf.enum.length > 0) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: true,
              title: `${op.summary} — Invalid Enum Value on "${bf.name}"`,
              description: `Out-of-domain enum value on "${bf.name}" is rejected with 400/422.`,
              category: 'NEGATIVE',
              istqbTechnique: 'EP',
              istqbRuleId: `ISTQB-EP-ENUM-INVALID:${bf.name}`,
              setupSteps: baseSetup,
              request: {
                method: op.method,
                path: templatedPath,
                body: { ...baseBody, [bf.name]: '__INVALID_ENUM_VALUE__' },
              },
              assertions: makeValidationErrorAssertion(),
              teardownSteps: [],
              source: 'SCHEMA',
            });
          }
        }
      }

      for (const qp of op.queryParams) {
        if (qp.type === 'integer' || qp.type === 'number') {
          if (qp.minimum !== undefined) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: true,
              title: `${op.summary} — Query "${qp.name}" Below Minimum (${qp.minimum - 1})`,
              description: `Query parameter "${qp.name}" below minimum=${qp.minimum} is rejected.`,
              category: 'BOUNDARY',
              istqbTechnique: 'BVA',
              istqbRuleId: `ISTQB-BVA-QRY-NUM-MIN:${qp.name}`,
              setupSteps: baseSetup,
              request: {
                method: op.method,
                path: templatedPath,
                query: { ...requiredQuery, [qp.name]: String(qp.minimum - 1) },
                body: baseBody,
              },
              assertions: makeValidationErrorAssertion(),
              teardownSteps: [],
              source: 'SCHEMA',
            });
          }
          if (qp.maximum !== undefined) {
            pushCase({
              operationId: op.operationId,
              recipeId: recipe?.id,
              useRecipeSetup: true,
              title: `${op.summary} — Query "${qp.name}" Above Maximum (${qp.maximum + 1})`,
              description: `Query parameter "${qp.name}" above maximum=${qp.maximum} is rejected.`,
              category: 'BOUNDARY',
              istqbTechnique: 'BVA',
              istqbRuleId: `ISTQB-BVA-QRY-NUM-MAX:${qp.name}`,
              setupSteps: baseSetup,
              request: {
                method: op.method,
                path: templatedPath,
                query: { ...requiredQuery, [qp.name]: String(qp.maximum + 1) },
                body: baseBody,
              },
              assertions: makeValidationErrorAssertion(),
              teardownSteps: [],
              source: 'SCHEMA',
            });
          }
        }
      }

      if (
        op.authHeader &&
        (op.responseStatuses.includes('401') || op.responseStatuses.includes('403'))
      ) {
        const expectedAuthCode = op.responseStatuses.includes('401') ? 401 : 403;
        pushCase({
          operationId: op.operationId,
          recipeId: recipe?.id,
          useRecipeSetup: false,
          omitAuthHeader: true,
          title: `${op.summary} — Missing Authorization Token (${expectedAuthCode})`,
          description: `Request without ${op.authHeader.headerName} header is rejected with HTTP ${expectedAuthCode}.`,
          category: 'SECURITY',
          istqbTechnique: 'DECISION_TABLE',
          istqbRuleId: 'ISTQB-DT-AUTH-MISSING',
          setupSteps: [],
          request: {
            method: op.method,
            path: templatedPath,
            query: Object.keys(requiredQuery).length > 0 ? requiredQuery : undefined,
            body: baseBody,
          },
          assertions: [
            {
              id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
              type: 'STATUS_CODE',
              expected: expectedAuthCode,
              description: `Unauthenticated call rejected with HTTP ${expectedAuthCode}`,
            },
          ],
          teardownSteps: [],
          source: 'SCHEMA',
        });
      }
    }
  }

  // Stage 2 Pre-Execution Gate: validate every generated schema test and attach OpenAPI Response JSON Schema assertions
  return validateSuiteContracts(generated, spec, recipes, {
    autoFix: true,
    attachSchemaAssertions: true,
  }).testCases;
}

export function computeIstqbObligationCoverage(
  spec: SpecRecord,
  testCases: TestCase[],
  options: SchemaGenerationOptions = {},
): IstqbCoverageReport {
  const recipes = synthesizePrerequisiteRecipes(spec);
  const scopeSet =
    options.operationIds && options.operationIds.length > 0 ? new Set(options.operationIds) : null;
  const scopedOps = scopeSet
    ? spec.operations.filter((op) => scopeSet.has(op.operationId))
    : spec.operations;
  const referenceObligations = generateSchemaTestCases(
    spec,
    recipes,
    scopeSet ? Array.from(scopeSet) : undefined,
    options,
  );
  const techniqueTotals: Record<IstqbTechnique, number> = {
    EP: 0,
    BVA: 0,
    DECISION_TABLE: 0,
    STATE_TRANSITION: 0,
    ERROR_GUESSING: 0,
  };

  let totalApplicable = 0;
  let totalCovered = 0;

  const operations: IstqbOperationObligations[] = scopedOps.map((op) => {
    const opRef = referenceObligations.filter((t) => t.operationId === op.operationId);
    const opActual = testCases.filter((t) => t.operationId === op.operationId && t.enabled !== false);
    const applicableRules = Array.from(
      new Set(opRef.map((t) => t.istqbRuleId || `${t.istqbTechnique}:${t.stableId}`)),
    );
    const actualRuleSet = new Set(
      opActual
        .map((t) => t.istqbRuleId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const actualTitles = new Set(opActual.map((t) => t.title.toLowerCase()));

    const coveredRules: string[] = [];
    const missingRules: string[] = [];
    for (const refTc of opRef) {
      const rid = refTc.istqbRuleId || `${refTc.istqbTechnique}:${refTc.stableId}`;
      if (coveredRules.includes(rid) || missingRules.includes(rid)) continue;
      if (actualRuleSet.has(rid) || actualTitles.has(refTc.title.toLowerCase())) {
        coveredRules.push(rid);
      } else {
        missingRules.push(rid);
      }
    }

    const techniqueCounts: Record<IstqbTechnique, number> = {
      EP: 0,
      BVA: 0,
      DECISION_TABLE: 0,
      STATE_TRANSITION: 0,
      ERROR_GUESSING: 0,
    };
    for (const tc of opActual) {
      const tech = tc.istqbTechnique ?? inferDefaultIstqbTechnique(tc.category);
      techniqueCounts[tech] += 1;
      techniqueTotals[tech] += 1;
    }

    const appLen = applicableRules.length;
    const covLen = coveredRules.length;
    totalApplicable += appLen;
    totalCovered += covLen;

    return {
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      applicableRules,
      coveredRules,
      missingRules,
      totalApplicable: appLen,
      totalCovered: covLen,
      coveragePct: appLen > 0 ? Math.round((covLen / appLen) * 1000) / 10 : 100,
      techniqueCounts,
    };
  });

  return {
    specId: spec.id,
    totalApplicable,
    totalCovered,
    overallCoveragePct:
      totalApplicable > 0 ? Math.round((totalCovered / totalApplicable) * 1000) / 10 : 100,
    techniqueTotals,
    operations,
  };
}

export interface HybridGenerationOptions extends ZeroCostAiCallOptions {
  mode?: 'HYBRID' | 'AI_ONLY' | 'SCHEMA_ONLY';
  operationIds?: string[];
  includeExtendedIstqb?: boolean;
  srsRequirements?: SrsRequirement[];
  deduplicateAgainstSchema?: boolean;
}

export async function generateHybridTestSuite(
  spec: SpecRecord,
  recipes: PrerequisiteRecipe[],
  options: HybridGenerationOptions = {},
): Promise<{
  testCases: TestCase[];
  usedAi: boolean;
  aiNote?: string;
  failedOperationIds?: string[];
}> {
  const mode = options.mode || 'HYBRID';
  const providers = resolveProviders(options);
  const hasAnyProvider = providers.keys.length > 0 || Boolean(providers.openAiBaseUrl);

  if (mode === 'AI_ONLY' && !hasAnyProvider) throw new Error('AI_ONLY requires an AI provider.');
  const schemaTests =
    mode === 'AI_ONLY'
      ? []
      : generateSchemaTestCases(spec, recipes, options.operationIds, {
          includeExtendedIstqb: options.includeExtendedIstqb,
        });

  if (mode === 'SCHEMA_ONLY' || !hasAnyProvider) {
    return {
      testCases: schemaTests,
      usedAi: false,
      aiNote: !hasAnyProvider
        ? 'Generated & Validated via Built-in OpenAPI Schema-Rule + Ajv Engine (configure Gemini/Ollama/Groq in Settings to add AI scenarios).'
        : 'Generated & Validated via Built-in Schema-Rule + Ajv Engine.',
    };
  }

  try {
    const targetOps = options.operationIds?.length
      ? spec.operations.filter((o) => options.operationIds!.includes(o.operationId))
      : spec.operations;
    if (targetOps.length === 0) {
      if (mode === 'AI_ONLY') throw new Error('No matching operations for AI_ONLY.');
      return { testCases: schemaTests, usedAi: false };
    }

    const recipeMap = new Map(recipes.map(r => [r.operationId, r]));
    const compactOps = targetOps.map(o => ({
      operationId: o.operationId,
      method: o.method,
      path: o.path,
      summary: o.summary,
      description: o.description,
      pathParams: o.pathParams,
      queryParams: o.queryParams,
      bodyFields: o.bodyFields,
      disallowAdditionalProperties: o.disallowAdditionalProperties,
      responseStatuses: o.responseStatuses,
      setupVariables: [...new Set(recipeMap.get(o.operationId)?.steps.flatMap(
        step => step.extractions.map(e => e.variableName),
      ))],
    }));

    const batches: (typeof compactOps)[] = [];
    let batch: typeof compactOps = [];
    let bytes = 0;
    for (const op of compactOps) {
      const size = Buffer.byteLength(JSON.stringify(op)) + 1;
      if (batch.length && (batch.length >= 4 || bytes + size > 16000)) {
        batches.push(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(op);
      bytes += size;
    }
    if (batch.length) batches.push(batch);

    type AiCase = {
      operationId: string;
      title: string;
      description: string;
      category: TestCategory;
      istqbTechnique?: IstqbTechnique;
      pathOverride?: string;
      bodyJson?: string;
      expectedStatus: number;
    };

    const VALID_TECHNIQUES = new Set<IstqbTechnique>([
      'EP',
      'BVA',
      'DECISION_TABLE',
      'STATE_TRANSITION',
      'ERROR_GUESSING',
    ]);

    const parsedAi: AiCase[] = [];
    const sources: string[] = [];
    const failedOperationIds: string[] = [];
    for (const batch of batches) {
      const batchOpPaths = new Set(batch.map((b) => b.path.toLowerCase()));
      const matchingSrs = (options.srsRequirements ?? [])
        .filter((r) => !r.expectedPathPattern || batchOpPaths.has(r.expectedPathPattern.toLowerCase()))
        .map((r) => ({ code: r.code, title: r.title, businessRules: r.businessRules }));

      const extraSrsLines =
        matchingSrs.length > 0
          ? [`Incorporate SRS business rules where applicable: ${JSON.stringify(matchingSrs)}`]
          : [];

      const skillPrompt = buildSkillBoundedPrompt(
        'qa-testcase-generator',
        batch,
        extraSrsLines,
        'Operations JSON:',
      );
      const prompt = skillPrompt.prompt;
      const hash = crypto.createHash('sha256').update(JSON.stringify([
        skillPrompt.skillHash, prompt, options.provider, options.model, providers.openAiModel, providers.openAiBaseUrl,
      ])).digest('hex');
      const ids = new Set(batch.map(op => op.operationId));
      try {
        const aiRes = await runZeroCostAiStructuredJson(
          prompt,
          {
            type: 'array',
            items: {
              type: 'object',
              required: ['operationId', 'title', 'description', 'category', 'expectedStatus'],
              properties: {
                operationId: { type: 'string' },
                title: { type: 'string' },
                description: { type: 'string' },
                category: { type: 'string', enum: ['POSITIVE', 'NEGATIVE', 'BOUNDARY', 'STATEFUL', 'SECURITY'] },
                istqbTechnique: {
                  type: 'string',
                  enum: ['EP', 'BVA', 'DECISION_TABLE', 'STATE_TRANSITION', 'ERROR_GUESSING'],
                },
                pathOverride: { type: 'string' },
                bodyJson: { type: 'string' },
                expectedStatus: { type: 'integer' },
              },
            },
          },
          {
            ...options,
            cacheKey: `suite:${skillPrompt.skillHash}:${hash}`,
            operationHash: hash,
            validateResponse: items => {
              if (!items.length) throw new Error('Empty AI response.');
              for (const item of items) {
                const row = item as AiCase;
                if (!row || !ids.has(row.operationId) || typeof row.title !== 'string' ||
                    !row.title.trim() || typeof row.description !== 'string' ||
                    !['POSITIVE', 'NEGATIVE', 'BOUNDARY', 'STATEFUL', 'SECURITY'].includes(row.category) ||
                    (row.istqbTechnique !== undefined && !VALID_TECHNIQUES.has(row.istqbTechnique)) ||
                    !Number.isInteger(row.expectedStatus) || row.expectedStatus < 100 || row.expectedStatus > 599 ||
                    (row.pathOverride !== undefined && typeof row.pathOverride !== 'string') ||
                    (row.bodyJson !== undefined && typeof row.bodyJson !== 'string')) {
                  throw new Error('Invalid AI test case.');
                }
                if (row.bodyJson) JSON.parse(row.bodyJson);
              }
            },
          },
        );
        parsedAi.push(...JSON.parse(aiRes.text) as AiCase[]);
        sources.push(`${aiRes.modelUsed} (${aiRes.cached ? 'cache' : 'live'})`);
      } catch {
        failedOperationIds.push(...ids);
      }
    }
    const opMap = new Map(spec.operations.map((o) => [o.operationId, o]));
    const now = new Date().toISOString();
    const merged = [...schemaTests];
    const seenDedupKeys = new Set<string>(
      options.deduplicateAgainstSchema ? schemaTests.map(buildTestCaseDedupKey) : [],
    );
    let deduplicatedCount = 0;

    for (const item of parsedAi) {
      const op = opMap.get(item.operationId);
      if (!op) continue;
      const recipe = recipeMap.get(op.operationId);
      const cat = item.category;

      const parsedBody: unknown = item.bodyJson ? JSON.parse(item.bodyJson) : buildValidBody(op);

      let normalizedPath = item.pathOverride
        ? sanitizeAiPathOverride(op.path, item.pathOverride)
        : toTemplatedPath(op.path);

      const recipeSteps = recipe ? recipe.steps : [];
      const extractedNames = new Set(
        recipeSteps.flatMap((s) => s.extractions.map((e) => e.variableName)),
      );
      const expects2xx = item.expectedStatus >= 200 && item.expectedStatus < 300;
      const pathOnly = normalizedPath.split('?')[0];
      const segments = pathOnly.split('/');
      const pathTemplate = op.path.split('/');
      if (expects2xx) {
        pathTemplate.forEach((segment, index) => {
          const name = segment.match(/^\{([^}]+)\}$/)?.[1];
          if (name && extractedNames.has(name)) segments[index] = `{{${name}}}`;
        });
        normalizedPath = segments.join('/') + normalizedPath.slice(pathOnly.length);
        if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
          for (const field of op.bodyFields) {
            if (extractedNames.has(field.name) && (field.required || field.name in parsedBody)) {
              (parsedBody as Record<string, unknown>)[field.name] = `{{${field.name}}}`;
            }
          }
        }
      }
      const requestBlob = JSON.stringify({ p: normalizedPath, b: parsedBody });
      const usesSetupVars = Array.from(requestBlob.matchAll(/\{\{([^}]+)\}\}/g)).some((m) =>
        extractedNames.has(m[1].trim()),
      );
      const needsAuthSetup =
        Boolean(op.authHeader) && extractedNames.has('authToken') && item.expectedStatus !== 401;
      const activeSetup = cat === 'POSITIVE' || usesSetupVars || needsAuthSetup ? recipeSteps : [];
      const providedVars = new Set<string>(
        activeSetup.flatMap((s) => s.extractions.map((e) => e.variableName)),
      );

      const cleanPath = String(fillOrphanPlaceholders(normalizedPath, providedVars, op));
      const hasBodySchema = op.bodyFields.length > 0 || Boolean(op.requestBodySchema) || Boolean(op.requestContentType);
      const cleanBody =
        hasBodySchema && parsedBody !== undefined
          ? fillOrphanPlaceholders(parsedBody, providedVars, op)
          : undefined;

      const malformedUuid = pathTemplate.some((segment, index) => {
        const field = op.pathParams.find(p => segment === `{${p.name}}` && p.format === 'uuid');
        return field && segments[index] && !segments[index].includes('{{') &&
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(segments[index]);
      });
      let resolvedExpectedStatus = expects2xx
        ? op.responseStatuses.includes(String(item.expectedStatus))
          ? item.expectedStatus
          : pickSuccessStatus(op)
        : item.expectedStatus;
      if (resolvedExpectedStatus === 404 && malformedUuid && op.responseStatuses.includes('422')) {
        resolvedExpectedStatus = 422;
      }

      const aiAssertions: TestAssertion[] =
        resolvedExpectedStatus === 400 || resolvedExpectedStatus === 422
          ? makeValidationErrorAssertion([400, 422])
          : [
              {
                id: `asrt_${crypto.randomUUID().slice(0, 6)}`,
                type: 'STATUS_CODE' as const,
                expected: resolvedExpectedStatus,
                description: `AI expected HTTP ${resolvedExpectedStatus}`,
              },
            ];

      const resolvedTechnique =
        item.istqbTechnique && VALID_TECHNIQUES.has(item.istqbTechnique)
          ? item.istqbTechnique
          : inferDefaultIstqbTechnique(cat);

      const partial = {
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup: activeSetup.length > 0,
        title: `[AI] ${item.title}`,
        description: item.description,
        category: cat,
        istqbTechnique: resolvedTechnique,
        istqbRuleId: `ISTQB-AI-${resolvedTechnique}`,
        setupSteps: activeSetup,
        request: {
          method: op.method,
          path: cleanPath,
          headers: buildDefaultHeaders(op, providedVars.has('authToken')),
          body: cleanBody,
        },
        assertions: aiAssertions,
        teardownSteps: expects2xx && recipe ? recipe.teardownSteps : [],
        source: (mode === 'HYBRID' ? 'HYBRID' : 'AI') as TestCase['source'],
      };

      const dedupKey = buildTestCaseDedupKey(partial);
      if (seenDedupKeys.has(dedupKey)) {
        deduplicatedCount += 1;
        continue;
      }
      seenDedupKeys.add(dedupKey);

      const existingCount = merged.filter(
        (t) => t.operationId === op.operationId && t.category === cat,
      ).length;
      const stableId = `TC-${op.operationId}-${CAT_SHORT[cat]}-${String(existingCount + 1).padStart(3, '0')}`;

      merged.push({
        ...partial,
        id: `tc_${crypto.randomUUID().slice(0, 10)}`,
        specId: spec.id,
        stableId,
        variant: 'V1_ORIGINAL',
        enabled: true,
        dependencyFootprint: buildDependencyFootprint(partial, spec),
        operationSchemaHash: computeOperationSchemaHash(op),
        lifecycleStatus: 'DRAFT',
        createdAt: now,
        updatedAt: now,
      });
    }

    const validatedBundle = validateSuiteContracts(merged, spec, recipes, {
      autoFix: true,
      attachSchemaAssertions: true,
    });

    const testCases = validatedBundle.testCases.filter(tc => tc.source === 'SCHEMA' || tc.validation?.valid);
    const aiCount = testCases.filter(tc => tc.source === 'HYBRID' || tc.source === 'AI').length;
    if (mode === 'AI_ONLY' && !aiCount) throw new Error('AI_ONLY produced no valid AI tests.');
    if (mode === 'AI_ONLY' && failedOperationIds.length) {
      throw new Error(`AI_ONLY failed for ${failedOperationIds.join(', ')}. Existing tests were preserved.`);
    }
    const skipped = merged.length - testCases.length;
    const details = [
      `Generated ${schemaTests.length} schema tests + ${aiCount} validated AI tests.`,
      sources.length ? `Responses: ${sources.join(', ')}.` : '',
      failedOperationIds.length ? `Failed operations: ${failedOperationIds.join(', ')}.` : '',
      deduplicatedCount ? `Deduplicated ${deduplicatedCount} duplicate AI test(s).` : '',
      skipped ? `Rejected ${skipped} invalid AI tests.` : '',
    ];
    return { testCases, usedAi: aiCount > 0, aiNote: details.filter(Boolean).join(' '), failedOperationIds };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (mode === 'AI_ONLY') throw err;
    return {
      testCases: schemaTests,
      usedAi: false,
      failedOperationIds: options.operationIds ?? spec.operations.map(op => op.operationId),
      aiNote: `AI call failed (${msg}); fell back cleanly to ${schemaTests.length} validated Schema-Rule tests.`,
    };
  }
}

export interface SeniorReviewOptions extends ZeroCostAiCallOptions {
  operationIds?: string[];
  lang?: 'en' | 'vi';
}

export async function reviewTestSuiteWithSeniorSkill(
  spec: SpecRecord,
  testCases: TestCase[],
  rtmReport?: SrsCoverageReport,
  options: SeniorReviewOptions = {},
): Promise<QaReviewReport> {
  const isVi = options.lang === 'vi';
  const scopeIds =
    options.operationIds && options.operationIds.length > 0 ? options.operationIds : undefined;
  const scopeSet = scopeIds ? new Set(scopeIds) : null;
  const istqbCov = computeIstqbObligationCoverage(spec, testCases, {
    includeExtendedIstqb: true,
    operationIds: scopeIds,
  });
  const findings: QaReviewFinding[] = [];
  const enabledTests = testCases.filter(
    (t) => t.enabled !== false && (!scopeSet || scopeSet.has(t.operationId)),
  );

  for (const opCov of istqbCov.operations) {
    const opTests = enabledTests.filter((t) => t.operationId === opCov.operationId);
    if (opTests.length === 0) {
      findings.push({
        severity: 'HIGH',
        ruleCode: 'ISTQB-OP-UNCOVERED',
        operationId: opCov.operationId,
        message: isVi
          ? `API ${opCov.method} ${opCov.path} (${opCov.operationId}) hiện chưa có bài test nào được bật.`
          : `Operation ${opCov.method} ${opCov.path} (${opCov.operationId}) has zero enabled test cases.`,
        suggestion: isVi
          ? 'Hãy bấm "Sinh Bộ Test" (chế độ Hybrid hoặc Quy tắc Schema) cho API này.'
          : 'Run ISTQB Rule-Based or Hybrid generation for this operation.',
      });
      continue;
    }
    if (opCov.missingRules.length > 0) {
      findings.push({
        severity: 'MEDIUM',
        ruleCode: 'ISTQB-OBLIGATION-GAP',
        operationId: opCov.operationId,
        message: isVi
          ? `API ${opCov.operationId} mới đạt ${opCov.totalCovered}/${opCov.totalApplicable} nghĩa vụ ISTQB (còn thiếu: ${opCov.missingRules.slice(0, 4).join(', ')}).`
          : `Operation ${opCov.operationId} covers ${opCov.totalCovered}/${opCov.totalApplicable} ISTQB obligations (missing: ${opCov.missingRules.slice(0, 4).join(', ')}).`,
        suggestion: isVi
          ? 'Bật tùy chọn "ISTQB Mở Rộng (EP/BVA/Auth)" và bấm Sinh Bộ Test để phủ kín các biên còn thiếu.'
          : 'Enable Extended ISTQB Rules when generating tests to fill remaining EP/BVA/Decision Table partitions.',
      });
    }
  }

  const recipes = synthesizePrerequisiteRecipes(spec);
  const recipeMap = new Map(recipes.map((r) => [r.operationId, r]));
  const seenSuiteKeys = new Map<string, TestCase>();

  for (const tc of enabledTests) {
    // Stage 2 Ajv & DAG contract check integrated directly into QA Senior Review
    const { report: ajvReport } = validateTestCaseContract(
      tc,
      spec,
      recipeMap.get(tc.operationId),
      { autoFix: false, attachSchemaAssertions: false },
    );
    if (!ajvReport.valid) {
      const errSummary = ajvReport.issues
        .filter((i) => i.severity === 'ERROR')
        .map((i) => i.message)
        .slice(0, 2)
        .join('; ');
      findings.push({
        severity: 'HIGH',
        ruleCode: 'AJV-CONTRACT-INVALID',
        operationId: tc.operationId,
        testStableId: tc.stableId,
        message: isVi
          ? `${tc.stableId} không đạt kiểm định hợp đồng Ajv/DAG: ${errSummary}`
          : `${tc.stableId} failed Stage 2 Ajv/DAG contract validation: ${errSummary}`,
        suggestion: isVi
          ? 'Bấm "Kiểm Định & Tự Sửa" để đồng bộ theo OpenAPI Schema hoặc chỉnh lại payload / mã HTTP kỳ vọng.'
          : 'Run Stage 2 Validate & Auto-Fix or fix the invalid request payload / expected HTTP status.',
      });
    }

    // Duplicate test case check (same request signature + expected status)
    const dedupKey = buildTestCaseDedupKey(tc);
    const firstSeen = seenSuiteKeys.get(dedupKey);
    if (firstSeen) {
      const bothDistinctSchemaRules =
        firstSeen.source === 'SCHEMA' &&
        tc.source === 'SCHEMA' &&
        Boolean(firstSeen.istqbRuleId) &&
        Boolean(tc.istqbRuleId) &&
        firstSeen.istqbRuleId !== tc.istqbRuleId;
      if (!bothDistinctSchemaRules) {
        findings.push({
          severity: 'MEDIUM',
          ruleCode: 'ISTQB-DUPLICATE-CASE',
          operationId: tc.operationId,
          testStableId: tc.stableId,
          message: isVi
            ? `${tc.stableId} bị trùng lặp kịch bản request và mã HTTP kỳ vọng với ${firstSeen.stableId}.`
            : `${tc.stableId} duplicates the exact request and expected HTTP status of ${firstSeen.stableId}.`,
          suggestion: isVi
            ? `Xóa bài test trùng ${tc.stableId} hoặc thay đổi phân vùng dữ liệu đầu vào / điều kiện kiểm chứng.`
            : `Delete duplicate case ${tc.stableId} or vary its input partition / response assertions.`,
        });
      }
    } else {
      seenSuiteKeys.set(dedupKey, tc);
    }

    if (tc.category === 'POSITIVE') {
      const hasDeepAssertion = tc.assertions.some(
        (a) => a.type !== 'STATUS_CODE' && a.type !== 'STATUS_IN',
      );
      if (!hasDeepAssertion) {
        findings.push({
          severity: 'MEDIUM',
          ruleCode: 'ISTQB-ASSERT-SHALLOW',
          operationId: tc.operationId,
          testStableId: tc.stableId,
          message: isVi
            ? `${tc.stableId} mới chỉ kiểm tra mã HTTP mà chưa kiểm chứng cấu trúc JSON Schema hoặc dữ liệu nghiệp vụ trả về.`
            : `${tc.stableId} only asserts HTTP status code without verifying response schema or business fields.`,
          suggestion: isVi
            ? 'Bấm "Kiểm Định & Tự Sửa" để tự động đính kèm kiểm tra JSON_SCHEMA hoặc thêm điều kiện JSON_PATH.'
            : 'Run Stage 2 Validate to attach JSON_SCHEMA assertions or add JSON_PATH / SUM_EQUALS / PRODUCT_EQUALS checks.',
        });
      }
    }
  }

  if (rtmReport) {
    for (const row of rtmReport.rows) {
      if (scopeSet && row.operationIds.length > 0 && !row.operationIds.some((id) => scopeSet.has(id))) {
        continue;
      }
      if (scopeSet && row.status === 'MISSING_API') {
        continue;
      }
      if (row.status === 'RULE_GAP' && row.linkedTestStableIds.length === 0) {
        findings.push({
          severity: 'HIGH',
          ruleCode: 'SRS-RULE-GAP',
          operationId: row.operationIds[0],
          message: isVi
            ? `Yêu cầu SRS ${row.requirementCode} (${row.requirementTitle}) còn thiếu bài test cho quy tắc: ${row.missingRules.join('; ')}.`
            : `SRS requirement ${row.requirementCode} (${row.requirementTitle}) has uncovered business rules: ${row.missingRules.join('; ')}.`,
          suggestion: isVi
            ? 'Mở mục Đối chiếu SRS ở Tab 1 và bấm "Sinh Bù Test Cho Rule Gap".'
            : row.suggestedAction || 'Generate SRS Rule Gap tests from the SRS Traceability panel.',
        });
      } else if (row.status === 'MISSING_API') {
        findings.push({
          severity: 'HIGH',
          ruleCode: 'SRS-MISSING-API',
          message: isVi
            ? `Yêu cầu SRS ${row.requirementCode} (${row.requirementTitle}) chưa có API tương ứng trong Swagger.`
            : `SRS requirement ${row.requirementCode} (${row.requirementTitle}) has no matching endpoint in Swagger.`,
          suggestion: isVi
            ? 'Phản hồi cho Developer bổ sung endpoint còn thiếu trước khi nghiệm thu phát hành.'
            : 'Escalate missing endpoint implementation to backend developers before production sign-off.',
        });
      }
    }
  }

  const baselineFindingsCount = findings.length;

  const providers = resolveProviders(options);
  const hasAnyProvider = providers.keys.length > 0 || Boolean(providers.openAiBaseUrl);
  const scopeLabel = scopeSet ? `[${Array.from(scopeSet).join(', ')}]` : `${istqbCov.operations.length} API`;
  let summary = isVi
    ? `Đánh giá QA Senior (${scopeLabel}): Đạt ${istqbCov.overallCoveragePct}% nghĩa vụ ISTQB với ${enabledTests.length} kịch bản kiểm thử (${findings.length} khuyến nghị).`
    : `Deterministic QA Senior Audit (${scopeLabel}): ${istqbCov.overallCoveragePct}% ISTQB obligation coverage across ${istqbCov.operations.length} operation(s) (${findings.length} finding(s)).`;
  let usedAi = false;

  if (hasAnyProvider) {
    try {
      const validOpIds = new Set(istqbCov.operations.map((o) => o.operationId));
      const validStableIds = new Set(enabledTests.map((t) => t.stableId));
      const langCode = isVi ? 'vi' : 'en';

      const perOperationSummary = istqbCov.operations.map((o) => {
        const opTests = enabledTests.filter((t) => t.operationId === o.operationId);
        const categoryCounts: Record<TestCategory, number> = {
          POSITIVE: opTests.filter((t) => t.category === 'POSITIVE').length,
          NEGATIVE: opTests.filter((t) => t.category === 'NEGATIVE').length,
          BOUNDARY: opTests.filter((t) => t.category === 'BOUNDARY').length,
          STATEFUL: opTests.filter((t) => t.category === 'STATEFUL').length,
          SECURITY: opTests.filter((t) => t.category === 'SECURITY').length,
        };
        const positiveTests = opTests.filter((t) => t.category === 'POSITIVE');
        const allPositiveHaveDeepAssertions =
          positiveTests.length > 0 &&
          positiveTests.every((t) => t.assertions.some((a) => a.type !== 'STATUS_CODE' && a.type !== 'STATUS_IN'));
        return {
          operationId: o.operationId,
          method: o.method,
          path: o.path,
          totalTests: opTests.length,
          coveragePct: o.coveragePct,
          missingRules: o.missingRules.slice(0, 5),
          categoryCounts,
          allPositiveHaveDeepAssertions,
        };
      });
      const perOpMap = new Map(perOperationSummary.map((item) => [item.operationId, item]));

      // Sample evenly across ALL operations (up to 80 total) so later operations never have tests chopped off
      const perOpLimit = Math.max(4, Math.floor(80 / Math.max(1, istqbCov.operations.length)));
      const sampledTests: TestCase[] = [];
      for (const o of istqbCov.operations) {
        const opTests = enabledTests.filter((t) => t.operationId === o.operationId);
        const byCat = new Map<TestCategory, TestCase[]>();
        for (const tc of opTests) {
          const arr = byCat.get(tc.category) ?? [];
          arr.push(tc);
          byCat.set(tc.category, arr);
        }
        // Round-robin across categories so every category present for this op is visible
        const picked: TestCase[] = [];
        let round = 0;
        while (picked.length < perOpLimit && picked.length < opTests.length) {
          let addedThisRound = false;
          for (const cat of ['POSITIVE', 'NEGATIVE', 'BOUNDARY', 'STATEFUL', 'SECURITY'] as const) {
            const list = byCat.get(cat);
            if (list && list[round] && picked.length < perOpLimit) {
              picked.push(list[round]);
              addedThisRound = true;
            }
          }
          if (!addedThisRound) break;
          round += 1;
        }
        sampledTests.push(...picked);
      }

      const srsGaps =
        rtmReport?.rows.filter(
          (r) =>
            (r.status === 'RULE_GAP' || (!scopeSet && r.status === 'MISSING_API')) &&
            (!scopeSet || r.operationIds.some((id) => scopeSet.has(id))),
        ) ?? [];

      const digestPayload = {
        outputLanguage: isVi ? 'Vietnamese (Tiếng Việt)' : 'English',
        evaluatedScope: scopeIds ?? 'ALL_OPERATIONS',
        perOperationSummary,
        testsDigest: sampledTests.slice(0, 80).map((t) => ({
          stableId: t.stableId,
          operationId: t.operationId,
          category: t.category,
          istqbTechnique: t.istqbTechnique,
          assertionTypes: t.assertions.map((a) => a.type),
          requirementIds: t.requirementIds ?? [],
        })),
        srsGaps,
        baselineFindingsCount,
      };
      const factualGuardrail =
        'FACTUAL ACCURACY RULE: Inspect perOperationSummary.categoryCounts before claiming any operation lacks POSITIVE, NEGATIVE, BOUNDARY, STATEFUL, or SECURITY tests. NEVER report a missing category when its count in categoryCounts is greater than 0. When all operations have 100% coveragePct and srsGaps is empty, report findings: [] or only LOW-severity advisory enhancements.';
      const langGuardrails = isVi
        ? [
            'MANDATORY LANGUAGE RULE: Write "summary" and EVERY finding "message" and "suggestion" strictly in natural, concise Vietnamese (Tiếng Việt). Keep technical identifiers (operationId, stableId, ISTQB tags) intact.',
            factualGuardrail,
            ...(scopeIds ? [`SCOPE RULE: Evaluate ONLY the selected operation(s): ${scopeIds.join(', ')}. Do NOT report missing tests for other unselected operations.`] : []),
          ]
        : [
            factualGuardrail,
            ...(scopeIds ? [`SCOPE RULE: Evaluate ONLY the selected operation(s): ${scopeIds.join(', ')}. Do NOT report missing tests for other unselected operations.`] : []),
          ];
      const skillPrompt = buildSkillBoundedPrompt('qa-senior-reviewer', digestPayload, langGuardrails);
      const digestHash = crypto
        .createHash('sha256')
        .update(JSON.stringify([skillPrompt.skillHash, langCode, digestPayload]))
        .digest('hex')
        .slice(0, 16);

      const aiRes = await runZeroCostAiStructuredJson(
        skillPrompt.prompt,
        {
          type: 'object',
          required: ['summary', 'findings'],
          properties: {
            summary: { type: 'string' },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                required: ['severity', 'ruleCode', 'message', 'suggestion'],
                properties: {
                  severity: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
                  ruleCode: { type: 'string' },
                  operationId: { type: 'string' },
                  testStableId: { type: 'string' },
                  message: { type: 'string' },
                  suggestion: { type: 'string' },
                },
              },
            },
          },
        },
        {
          ...options,
          cacheKey: `senior_review_v2:${langCode}:${skillPrompt.skillHash}:${digestHash}`,
          operationHash: digestHash,
          validateResponse: (raw) => {
            const obj = raw as unknown as { summary?: unknown; findings?: unknown[] };
            if (!obj || typeof obj.summary !== 'string' || !Array.isArray(obj.findings)) {
              throw new Error('Invalid QA senior review JSON.');
            }
          },
        },
      );
      const parsed = JSON.parse(aiRes.text) as {
        summary: string;
        findings: QaReviewFinding[];
      };
      if (parsed.summary?.trim()) summary = parsed.summary.trim();

      const isContradictedByCounts = (f: QaReviewFinding): boolean => {
        const opStat = f.operationId ? perOpMap.get(f.operationId) : undefined;
        if (!opStat) return false;
        const msg = f.message || '';
        const checks: Array<[TestCategory, RegExp]> = [
          [
            'NEGATIVE',
            /(?:chưa có|thiếu|không có|no |zero |missing |lacks? ).{0,40}\b(?:negative|âm tính)\b|\b(?:negative|âm tính)\b.{0,30}(?:missing|absent|none|\b0\b|chưa có)/i,
          ],
          [
            'BOUNDARY',
            /(?:chưa có|thiếu|không có|no |zero |missing |lacks? ).{0,40}\b(?:boundary|biên|bva)\b|\b(?:boundary|bva)\b.{0,30}(?:missing|absent|none|\b0\b|chưa có)/i,
          ],
          [
            'SECURITY',
            /(?:chưa có|thiếu|không có|no |zero |missing |lacks? ).{0,40}\b(?:security|bảo mật|401)\b|\b(?:security)\b.{0,30}(?:missing|absent|none|\b0\b|chưa có)/i,
          ],
          [
            'STATEFUL',
            /(?:chưa có|thiếu|không có|no |zero |missing |lacks? ).{0,40}\b(?:stateful|trạng thái)\b|\b(?:stateful)\b.{0,30}(?:missing|absent|none|\b0\b|chưa có)/i,
          ],
          [
            'POSITIVE',
            /(?:chưa có|thiếu|không có|no |zero |missing |lacks? ).{0,40}\b(?:positive|tích cực)\b|\b(?:positive)\b.{0,30}(?:missing|absent|none|\b0\b|chưa có)/i,
          ],
        ];
        return checks.some(([cat, re]) => opStat.categoryCounts[cat] > 0 && re.test(msg));
      };

      const isFullyCoveredBaseline =
        istqbCov.overallCoveragePct === 100 && srsGaps.length === 0 && baselineFindingsCount === 0;
      const existingKeys = new Set(
        findings.map((f) => `${f.ruleCode}:${f.operationId ?? ''}:${f.testStableId ?? ''}`),
      );
      for (const f of parsed.findings) {
        if (f.operationId && !validOpIds.has(f.operationId)) continue;
        if (f.testStableId && !validStableIds.has(f.testStableId)) continue;
        if (!['HIGH', 'MEDIUM', 'LOW'].includes(f.severity)) continue;
        if (isContradictedByCounts(f)) continue;
        const normalizedFinding: QaReviewFinding = isFullyCoveredBaseline
          ? { ...f, severity: 'LOW' }
          : f;
        const key = `${normalizedFinding.ruleCode}:${normalizedFinding.operationId ?? ''}:${normalizedFinding.testStableId ?? ''}`;
        if (!existingKeys.has(key)) {
          findings.push(normalizedFinding);
          existingKeys.add(key);
        }
      }
      usedAi = true;
    } catch {
      // Deterministic audit remains authoritative if AI provider fails
    }
  }

  const penalty = findings.reduce(
    (acc, f) => acc + (f.severity === 'HIGH' ? 14 : f.severity === 'MEDIUM' ? 6 : 2),
    0,
  );
  const scorePct = Math.max(
    0,
    Math.min(100, Math.round(istqbCov.overallCoveragePct * 0.6 + Math.max(0, 40 - penalty))),
  );

  return {
    specId: spec.id,
    scorePct,
    summary,
    findings,
    skillRoleUsed: 'qa-senior-reviewer',
    usedAi,
    reviewedAt: new Date().toISOString(),
  };
}
