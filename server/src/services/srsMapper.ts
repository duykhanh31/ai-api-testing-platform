import crypto from 'node:crypto';
import { validateTestCaseContract } from './contractValidator.ts';
import { buildSkillBoundedPrompt } from './skillLoader.ts';
import {
  buildDependencyFootprint,
  buildValidBody,
  computeOperationSchemaHash,
  runZeroCostAiStructuredJson,
  toTemplatedPath,
} from './testGenerator.ts';
import type {
  ExecutionStep,
  HttpMethod,
  ParsedOperation,
  PrerequisiteRecipe,
  RtmMappingRow,
  SpecRecord,
  SrsCoverageReport,
  SrsDocumentRecord,
  SrsRequirement,
  SrsRuleCheckSpec,
  TestAssertion,
  TestCase,
  TestCategory,
  VariableExtraction,
} from '../../../shared/types.ts';

const VALID_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const CAT_SHORT: Record<TestCategory, string> = {
  POSITIVE: 'POS',
  NEGATIVE: 'NEG',
  BOUNDARY: 'BND',
  STATEFUL: 'STF',
  SECURITY: 'SEC',
};

function normalizePathStructure(rawPath: string): string {
  return (
    '/' +
    rawPath
      .split('?')[0]
      .trim()
      .split('/')
      .filter(Boolean)
      .map((seg) => (/^\{[^}]+\}$/.test(seg) || /^:[a-zA-Z0-9_]+$/.test(seg) ? '{param}' : seg.toLowerCase()))
      .join('/')
  );
}

export function parseSrsDocumentDeterministic(rawText: string): SrsRequirement[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as SrsRequirement[] | { requirements?: SrsRequirement[] };
      const arr = Array.isArray(parsed) ? parsed : parsed.requirements ?? [];
      if (arr.length > 0) {
        return arr.map((item, idx) => ({
          id: item.id || `req_${idx + 1}`,
          code: item.code || `REQ-${String(idx + 1).padStart(3, '0')}`,
          title: item.title || `Requirement ${idx + 1}`,
          module: item.module || 'General',
          description: item.description || item.title || '',
          expectedMethod:
            item.expectedMethod && VALID_METHODS.has(item.expectedMethod) ? item.expectedMethod : undefined,
          expectedPathPattern: item.expectedPathPattern,
          expectedStatuses: Array.isArray(item.expectedStatuses) ? item.expectedStatuses : undefined,
          businessRules: Array.isArray(item.businessRules) ? item.businessRules : [],
          ruleChecks: Array.isArray(item.ruleChecks) ? item.ruleChecks : undefined,
          priority: item.priority === 'HIGH' || item.priority === 'LOW' ? item.priority : 'MEDIUM',
        }));
      }
    } catch {
      // Fall through to Markdown parser
    }
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  const requirements: SrsRequirement[] = [];
  let current: SrsRequirement | null = null;

  const flushCurrent = () => {
    if (!current) return;
    if (!current.description) {
      current.description = current.businessRules[0] || current.title;
    }
    requirements.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Structured heading: ### REQ-MS-001: List Product Catalog
    const headingMatch = line.match(/^#{2,4}\s+(REQ-[A-Z0-9_-]+)\s*[:\-–—]\s*(.+)$/i);
    if (headingMatch) {
      flushCurrent();
      current = {
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: headingMatch[1].toUpperCase(),
        title: headingMatch[2].trim(),
        module: 'General',
        description: '',
        businessRules: [],
        priority: 'MEDIUM',
      };
      continue;
    }

    // Markdown table row: | REQ-001 | Module | GET /api/items | Description |
    const tableMatch = line.match(/^\|\s*(REQ-[A-Z0-9_-]+)\s*\|(.+)\|$/i);
    if (tableMatch && !current) {
      const cells = tableMatch[2].split('|').map((c) => c.trim());
      const epCell = cells.find((c) => /^(GET|POST|PUT|PATCH|DELETE)\s+\/\S+/i.test(c)) || '';
      const epParts = epCell.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/i);
      const titleCell = cells[0] || tableMatch[1];
      const ruleCell = cells[cells.length - 1] || titleCell;
      requirements.push({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: tableMatch[1].toUpperCase(),
        title: titleCell,
        module: cells.length >= 3 ? cells[1] : 'General',
        description: ruleCell,
        expectedMethod: epParts ? (epParts[1].toUpperCase() as HttpMethod) : undefined,
        expectedPathPattern: epParts ? epParts[2] : undefined,
        businessRules: [ruleCell],
        priority: 'MEDIUM',
      });
      continue;
    }

    if (!current) continue;

    const kvMatch = line.match(/^[-*]\s*\*\*([^*]+?):\*\*\s*(.+)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim().toLowerCase();
      const val = kvMatch[2].trim();
      if (key === 'module') {
        current.module = val;
      } else if (key === 'priority') {
        const up = val.toUpperCase();
        if (up === 'HIGH' || up === 'MEDIUM' || up === 'LOW') current.priority = up;
      } else if (key === 'endpoint') {
        const ep = val.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/i);
        if (ep) {
          current.expectedMethod = ep[1].toUpperCase() as HttpMethod;
          current.expectedPathPattern = ep[2];
        }
      } else if (key === 'statuses') {
        const codes = val
          .split(/[,\s]+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n >= 100 && n <= 599);
        if (codes.length > 0) current.expectedStatuses = codes;
      } else if (key === 'rule' || key === 'business rule') {
        current.businessRules.push(val);
        if (!current.description) current.description = val;
      } else if (key === 'checkjson') {
        try {
          const check = JSON.parse(val) as SrsRuleCheckSpec;
          if (check && check.id && check.expectedStatus) {
            current.ruleChecks = [...(current.ruleChecks ?? []), check];
          }
        } catch {
          // Ignore malformed CheckJSON metadata
        }
      }
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      current.businessRules.push(bulletMatch[1].trim());
    } else if (!line.startsWith('#') && !line.startsWith('---')) {
      current.description = current.description
        ? `${current.description} ${line}`
        : line;
    }
  }

  flushCurrent();
  return requirements;
}

export async function extractSrsRequirements(
  rawText: string,
  spec?: SpecRecord,
  aiOptions: Parameters<typeof runZeroCostAiStructuredJson>[2] = {},
): Promise<{ requirements: SrsRequirement[]; usedAi: boolean }> {
  const deterministic = parseSrsDocumentDeterministic(rawText);
  if (deterministic.length > 0) {
    return { requirements: deterministic, usedAi: false };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { requirements: [], usedAi: false };
  }

  try {
    const knownOps = (spec?.operations ?? []).map((o) => ({
      operationId: o.operationId,
      method: o.method,
      path: o.path,
      summary: o.summary,
    }));
    const skillPrompt = buildSkillBoundedPrompt('qa-srs-mapper', {
      srsText: trimmed.slice(0, 14000),
      knownOpenApiOperations: knownOps,
    });
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify([skillPrompt.skillHash, trimmed, knownOps]))
      .digest('hex')
      .slice(0, 16);

    const aiRes = await runZeroCostAiStructuredJson(
      skillPrompt.prompt,
      {
        type: 'array',
        items: {
          type: 'object',
          required: ['code', 'title', 'module', 'description', 'businessRules', 'priority'],
          properties: {
            code: { type: 'string' },
            title: { type: 'string' },
            module: { type: 'string' },
            description: { type: 'string' },
            expectedMethod: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
            expectedPathPattern: { type: 'string' },
            expectedStatuses: { type: 'array', items: { type: 'integer' } },
            businessRules: { type: 'array', items: { type: 'string' } },
            priority: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
          },
        },
      },
      {
        ...aiOptions,
        cacheKey: `srs_map:${skillPrompt.skillHash}:${hash}`,
        operationHash: hash,
        validateResponse: (items) => {
          if (!items.length) throw new Error('Empty SRS extraction response');
        },
      },
    );

    const parsed = JSON.parse(aiRes.text) as Array<Omit<SrsRequirement, 'id'>>;
    return {
      requirements: parsed.map((r, i) => ({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: r.code || `REQ-${String(i + 1).padStart(3, '0')}`,
        title: r.title || `Requirement ${i + 1}`,
        module: r.module || 'General',
        description: r.description || r.title || '',
        expectedMethod: r.expectedMethod && VALID_METHODS.has(r.expectedMethod) ? r.expectedMethod : undefined,
        expectedPathPattern: r.expectedPathPattern,
        expectedStatuses: r.expectedStatuses,
        businessRules: Array.isArray(r.businessRules) ? r.businessRules : [],
        priority: r.priority === 'HIGH' || r.priority === 'LOW' ? r.priority : 'MEDIUM',
      })),
      usedAi: true,
    };
  } catch {
    // Fallback deterministic paragraph splitter when AI is unconfigured
    const fallbackParagraphs = trimmed
      .split(/\n{2,}/)
      .map((p) => p.replace(/^#+\s*/, '').trim())
      .filter((p) => p.length > 12);
    return {
      requirements: fallbackParagraphs.map((p, idx) => ({
        id: `req_${idx + 1}`,
        code: `REQ-${String(idx + 1).padStart(3, '0')}`,
        title: p.slice(0, 72),
        module: 'General',
        description: p,
        businessRules: [p],
        priority: 'MEDIUM',
      })),
      usedAi: false,
    };
  }
}

function matchRequirementToOperations(req: SrsRequirement, operations: ParsedOperation[]): ParsedOperation[] {
  if (req.expectedPathPattern) {
    const expectedNorm = normalizePathStructure(req.expectedPathPattern);
    const exactMatches = operations.filter((op) => {
      const pathSame = normalizePathStructure(op.path) === expectedNorm;
      const methodSame = !req.expectedMethod || op.method === req.expectedMethod;
      return pathSame && methodSame;
    });
    return exactMatches;
  }

  const tokens = `${req.title} ${req.description}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4);
  if (tokens.length === 0) return [];

  return operations.filter((op) => {
    if (req.expectedMethod && op.method !== req.expectedMethod) return false;
    const hay = `${op.operationId} ${op.path} ${op.summary} ${op.description}`.toLowerCase();
    const hits = tokens.filter((tok) => hay.includes(tok)).length;
    return hits >= Math.min(2, tokens.length);
  });
}

function isRuleCheckSatisfied(check: SrsRuleCheckSpec, reqCode: string, opTests: TestCase[]): boolean {
  return opTests.some((tc) => {
    if (tc.enabled === false) return false;
    if (
      tc.requirementIds?.includes(reqCode) &&
      (tc.istqbRuleId?.includes(check.id) || tc.title.includes(check.id))
    ) {
      return true;
    }
    if (check.postSetupOperationId) {
      const hasPostStep = tc.setupSteps.some((s) => s.operationId === check.postSetupOperationId);
      const expectsStatus = tc.assertions.some(
        (a) =>
          (a.type === 'STATUS_CODE' && a.expected === check.expectedStatus) ||
          (a.type === 'STATUS_IN' && Array.isArray(a.expected) && a.expected.includes(check.expectedStatus)),
      );
      if (!hasPostStep || !expectsStatus) return false;
    }
    if (check.assertions && check.assertions.length > 0) {
      return check.assertions.every((reqAsrt) =>
        tc.assertions.some(
          (a) => a.type === reqAsrt.type && (!reqAsrt.target || a.target === reqAsrt.target),
        ),
      );
    }
    return Boolean(check.postSetupOperationId);
  });
}

export function buildSrsToSwaggerRtm(
  srs: SrsDocumentRecord,
  spec: SpecRecord,
  existingTests: TestCase[],
): SrsCoverageReport {
  const rows: RtmMappingRow[] = [];
  const mappedOpIds = new Set<string>();
  let coveredCount = 0;
  let ruleGapCount = 0;
  let missingApiCount = 0;

  for (const req of srs.requirements) {
    const matchedOps = matchRequirementToOperations(req, spec.operations);
    if (matchedOps.length === 0) {
      missingApiCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: [],
        endpoints: req.expectedPathPattern
          ? [`${req.expectedMethod ?? 'ANY'} ${req.expectedPathPattern} (Missing in Swagger)`]
          : [],
        status: 'MISSING_API',
        matchedRules: [],
        missingRules: req.businessRules.length > 0 ? req.businessRules : [req.description],
        suggestedAction: `Backend gap: implement ${req.expectedMethod ?? ''} ${req.expectedPathPattern ?? req.title} in OpenAPI/Swagger.`,
        linkedTestStableIds: [],
      });
      continue;
    }

    for (const op of matchedOps) mappedOpIds.add(op.operationId);
    const opTests = existingTests.filter(
      (t) => t.enabled !== false && matchedOps.some((o) => o.operationId === t.operationId),
    );
    const matchedRules: string[] = [];
    const missingRules: string[] = [];

    // Verify special business statuses (e.g. 409) declared in SRS vs Swagger
    for (const code of req.expectedStatuses ?? []) {
      if (code === 409 && !matchedOps.some((o) => o.responseStatuses.includes('409'))) {
        missingRules.push(`Swagger omits declared HTTP 409 Conflict required by ${req.code}.`);
      }
    }

    // Verify structured SRS business checks against existing test suite
    for (const check of req.ruleChecks ?? []) {
      if (isRuleCheckSatisfied(check, req.code, opTests)) {
        matchedRules.push(check.description);
      } else {
        missingRules.push(check.description);
      }
    }

    if (opTests.length === 0 && missingRules.length === 0) {
      missingRules.push('No enabled test cases currently cover this mapped endpoint.');
    } else if (missingRules.length === 0 && matchedRules.length === 0) {
      matchedRules.push(...(req.businessRules.length > 0 ? req.businessRules : [req.description]));
    }

    const linkedTestStableIds = opTests
      .filter((t) => {
        if (!req.ruleChecks || req.ruleChecks.length === 0) return true;
        return t.requirementIds?.includes(req.code) ?? false;
      })
      .map((t) => t.stableId);

    if (missingRules.length > 0) {
      ruleGapCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: matchedOps.map((o) => o.operationId),
        endpoints: matchedOps.map((o) => `${o.method} ${o.path}`),
        status: 'RULE_GAP',
        matchedRules,
        missingRules,
        suggestedAction: 'Click "Generate Gap Tests" to synthesize executable business-rule tests from SRS.',
        linkedTestStableIds,
      });
    } else {
      coveredCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: matchedOps.map((o) => o.operationId),
        endpoints: matchedOps.map((o) => `${o.method} ${o.path}`),
        status: 'COVERED',
        matchedRules,
        missingRules: [],
        suggestedAction: 'Requirement covered by Swagger contract & test suite.',
        linkedTestStableIds,
      });
    }
  }

  let unmappedApiCount = 0;
  for (const op of spec.operations) {
    if (!mappedOpIds.has(op.operationId)) {
      unmappedApiCount += 1;
      const opTests = existingTests
        .filter((t) => t.operationId === op.operationId && t.enabled !== false)
        .map((t) => t.stableId);
      rows.push({
        module: op.tags[0] || 'Technical / Unmapped',
        operationIds: [op.operationId],
        endpoints: [`${op.method} ${op.path}`],
        status: 'UNMAPPED_API',
        matchedRules: [],
        missingRules: ['Endpoint exists in Swagger but is not referenced in the SRS document.'],
        suggestedAction: 'Confirm whether this is a technical/internal endpoint (e.g. /health) or an undocumented feature.',
        linkedTestStableIds: opTests,
      });
    }
  }

  const totalRequirements = srs.requirements.length;
  const presentEndpoints = coveredCount + ruleGapCount;
  return {
    srsId: srs.id,
    specId: spec.id,
    mappingStatus: srs.mappingStatus,
    totalRequirements,
    coveredCount,
    ruleGapCount,
    missingApiCount,
    unmappedApiCount,
    endpointPresencePct:
      totalRequirements > 0 ? Math.round((presentEndpoints / totalRequirements) * 1000) / 10 : 100,
    requirementCoveragePct:
      totalRequirements > 0 ? Math.round((coveredCount / totalRequirements) * 1000) / 10 : 100,
    rows,
    generatedAt: new Date().toISOString(),
  };
}

function buildPostSetupStep(op: ParsedOperation): ExecutionStep {
  const extractions: VariableExtraction[] = [];
  for (const code of ['201', '200']) {
    const props = (op.responseSchemas[code]?.properties ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(props)) {
      if (/id$/i.test(k)) {
        extractions.push({ variableName: k, jsonPath: `$.${k}` });
      }
    }
    if (extractions.length > 0) break;
  }
  const status = op.responseStatuses.includes('201') ? 201 : 200;
  return {
    id: `step_srs_${op.operationId}_${crypto.randomUUID().slice(0, 6)}`,
    label: `SRS State Transition: ${op.operationId}`,
    operationId: op.operationId,
    method: op.method,
    path: toTemplatedPath(op.path),
    headers: op.authHeader ? { [op.authHeader.headerName]: op.authHeader.valueTemplate } : undefined,
    body: buildValidBody(op),
    expectedStatus: status,
    extractions,
  };
}

export function tagTestCasesWithSrsRequirements(
  srs: SrsDocumentRecord,
  spec: SpecRecord,
  existingTests: TestCase[],
): TestCase[] {
  const now = new Date().toISOString();
  const reqCodesByOp = new Map<string, Set<string>>();
  for (const req of srs.requirements) {
    if (req.ruleChecks && req.ruleChecks.length > 0) continue;
    const matched = matchRequirementToOperations(req, spec.operations);
    for (const op of matched) {
      const set = reqCodesByOp.get(op.operationId) ?? new Set<string>();
      set.add(req.code);
      reqCodesByOp.set(op.operationId, set);
    }
  }
  return existingTests.map((tc) => {
    const extraCodes = reqCodesByOp.get(tc.operationId);
    if (!extraCodes || extraCodes.size === 0) return tc;
    const mergedIds = Array.from(new Set([...(tc.requirementIds ?? []), ...extraCodes]));
    return mergedIds.length === (tc.requirementIds?.length ?? 0)
      ? tc
      : { ...tc, requirementIds: mergedIds, updatedAt: now };
  });
}

export function synthesizeGapTestsFromRtm(
  spec: SpecRecord,
  recipes: PrerequisiteRecipe[],
  srs: SrsDocumentRecord,
  existingTests: TestCase[],
): { addedTests: TestCase[]; updatedExisting: TestCase[] } {
  const recipeMap = new Map(recipes.map((r) => [r.operationId, r]));
  const now = new Date().toISOString();

  // 1. Tag requirementIds onto existing matching baseline tests
  const updatedExisting = tagTestCasesWithSrsRequirements(srs, spec, existingTests);

  // 2. Synthesize executable tests for uncovered SRS ruleChecks
  const addedTests: TestCase[] = [];
  const allWorking = [...updatedExisting];

  for (const req of srs.requirements) {
    if (!req.ruleChecks || req.ruleChecks.length === 0) continue;
    const matchedOps = matchRequirementToOperations(req, spec.operations);
    if (matchedOps.length === 0) continue;
    const op = matchedOps[0];
    const recipe = recipeMap.get(op.operationId);
    const opTests = allWorking.filter((t) => t.operationId === op.operationId);

    for (const check of req.ruleChecks) {
      if (isRuleCheckSatisfied(check, req.code, opTests)) continue;

      const cat = check.category || 'POSITIVE';
      const prefix = `TC-${op.operationId}-${CAT_SHORT[cat]}-`;
      let maxSeq = 0;
      for (const t of allWorking) {
        if (t.stableId.startsWith(prefix)) {
          const seq = Number.parseInt(t.stableId.slice(prefix.length), 10);
          if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
        }
      }
      const stableId = `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;

      const baseSetup = recipe ? [...recipe.steps] : [];
      let useRecipeSetup = Boolean(recipe);
      if (check.postSetupOperationId) {
        const postOp = spec.operations.find((o) => o.operationId === check.postSetupOperationId);
        if (postOp) {
          // Ensure prerequisite recipe of postOp (e.g. setCartItem populating the cart before createOrder) runs first!
          const postRecipe = recipeMap.get(postOp.operationId);
          const combinedSteps = postRecipe && postRecipe.steps.length > baseSetup.length
            ? [...postRecipe.steps]
            : [...baseSetup];
          combinedSteps.push(buildPostSetupStep(postOp));
          baseSetup.splice(0, baseSetup.length, ...combinedSteps);
          useRecipeSetup = false;
        }
      }

      const assertions: TestAssertion[] = [
        {
          id: `asrt_srs_status_${crypto.randomUUID().slice(0, 6)}`,
          type: 'STATUS_CODE',
          expected: check.expectedStatus,
          description: `[${req.code}] Expected HTTP ${check.expectedStatus}`,
        },
        ...(check.assertions ?? []).map((a) => ({
          id: `asrt_srs_${crypto.randomUUID().slice(0, 6)}`,
          type: a.type,
          target: a.target,
          expected: a.expected,
          description: `[${req.code}] ${a.description}`,
        })),
      ];

      const validBody = buildValidBody(op);
      const body =
        check.requestBodyOverride && validBody && typeof validBody === 'object' && !Array.isArray(validBody)
          ? { ...(validBody as Record<string, unknown>), ...check.requestBodyOverride }
          : validBody;

      const partial = {
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup,
        title: `[SRS ${req.code}] ${op.summary || op.operationId} — ${check.description}`,
        description: `${req.title}: ${check.description}`,
        category: cat,
        istqbTechnique: check.istqbTechnique,
        istqbRuleId: `ISTQB-SRS:${req.code}:${check.id}`,
        requirementIds: [req.code],
        setupSteps: baseSetup,
        request: {
          method: op.method,
          path: toTemplatedPath(op.path),
          headers: op.authHeader ? { [op.authHeader.headerName]: op.authHeader.valueTemplate } : undefined,
          body,
        },
        assertions,
        teardownSteps: check.expectedStatus < 300 && recipe ? recipe.teardownSteps : [],
        source: 'SCHEMA' as const,
      };

      const rawTc: TestCase = {
        ...partial,
        id: `tc_${crypto.randomUUID().slice(0, 10)}`,
        specId: spec.id,
        stableId,
        variant: 'V1_ORIGINAL',
        enabled: true,
        dependencyFootprint: buildDependencyFootprint(partial, spec),
        operationSchemaHash: computeOperationSchemaHash(op),
        lifecycleStatus: 'VALIDATED',
        createdAt: now,
        updatedAt: now,
      };

      const validated = validateTestCaseContract(rawTc, spec, recipe, {
        autoFix: true,
        attachSchemaAssertions: check.expectedStatus >= 200 && check.expectedStatus < 300,
      }).testCase;

      addedTests.push(validated);
      allWorking.push(validated);
    }
  }

  return { addedTests, updatedExisting };
}
