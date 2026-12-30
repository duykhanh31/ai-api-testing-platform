import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { validatePayloadAgainstSchema } from './contractValidator.ts';
import type { ParsedOperation, SpecRecord } from '../../../shared/types.ts';

interface SpecSandboxState {
  knownIds: Set<string>;
  cancelledIds: Set<string>;
  uniqueValuesByOp: Map<string, Set<string>>;
  recordsById: Map<string, Record<string, unknown>>;
}

const sandboxStates = new Map<string, SpecSandboxState>();

function getSandboxState(specId: string): SpecSandboxState {
  let st = sandboxStates.get(specId);
  if (!st) {
    st = {
      knownIds: new Set<string>(),
      cancelledIds: new Set<string>(),
      uniqueValuesByOp: new Map<string, Set<string>>(),
      recordsById: new Map<string, Record<string, unknown>>(),
    };
    sandboxStates.set(specId, st);
  }
  return st;
}

function matchOperation(
  spec: SpecRecord,
  method: string,
  subPath: string,
): { op: ParsedOperation; pathParams: Record<string, string> } | null {
  const cleanSub = ('/' + subPath.replace(/^\/+|\/+$/g, '')).replace(/\/+/g, '/');
  const reqSegs = cleanSub === '/' ? [] : cleanSub.slice(1).split('/');
  const upperMethod = method.toUpperCase();

  let best: { op: ParsedOperation; pathParams: Record<string, string>; staticScore: number } | null = null;

  for (const op of spec.operations) {
    if (op.method !== upperMethod) continue;
    const opClean = ('/' + op.path.replace(/^\/+|\/+$/g, '')).replace(/\/+/g, '/');
    const opSegs = opClean === '/' ? [] : opClean.slice(1).split('/');
    if (opSegs.length !== reqSegs.length) continue;

    const params: Record<string, string> = {};
    let staticScore = 0;
    let matched = true;

    for (let i = 0; i < opSegs.length; i += 1) {
      const oSeg = opSegs[i];
      const rSeg = decodeURIComponent(reqSegs[i]);
      const paramMatch = oSeg.match(/^\{([^}]+)\}$/);
      if (paramMatch) {
        params[paramMatch[1]] = rSeg;
      } else if (oSeg.toLowerCase() === rSeg.toLowerCase()) {
        staticScore += 2;
      } else {
        matched = false;
        break;
      }
    }

    if (matched && (!best || staticScore > best.staticScore)) {
      best = { op, pathParams: params, staticScore };
    }
  }

  return best ? { op: best.op, pathParams: best.pathParams } : null;
}

function containsNullByte(val: unknown): boolean {
  if (typeof val === 'string') return val.includes('\u0000') || val.includes('%00');
  if (Array.isArray(val)) return val.some(containsNullByte);
  if (val && typeof val === 'object') return Object.values(val as Record<string, unknown>).some(containsNullByte);
  return false;
}

function isSuspiciousInjectionProbe(val: string): boolean {
  return /(\u0000|' ?OR ?'|;--|\bDROP\s+TABLE\b|\bUNION\s+SELECT\b)/i.test(val);
}

function pickValidationStatus(op: ParsedOperation): number {
  return op.responseStatuses.includes('422') ? 422 : 400;
}

function synthesizeSchemaResponse(
  schema: Record<string, unknown> | undefined,
  seed: Record<string, unknown>,
): unknown {
  if (!schema || typeof schema !== 'object') {
    return Object.keys(seed).length > 0 ? seed : { ok: true };
  }
  const typ = schema.type;
  if (typ === 'array') {
    const itemSchema = schema.items as Record<string, unknown> | undefined;
    return [synthesizeSchemaResponse(itemSchema, seed)];
  }
  if (typ === 'object' || schema.properties) {
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(props)) {
      if (seed[key] !== undefined) {
        out[key] = seed[key];
        continue;
      }
      if (Array.isArray(prop.enum) && prop.enum.length > 0) {
        out[key] = prop.enum[0];
      } else if (prop.const !== undefined) {
        out[key] = prop.const;
      } else if (prop.type === 'integer' || prop.type === 'number') {
        out[key] = typeof prop.minimum === 'number' ? Math.max(1, prop.minimum) : 1;
      } else if (prop.type === 'boolean') {
        out[key] = true;
      } else if (prop.type === 'array') {
        out[key] = [synthesizeSchemaResponse(prop.items as Record<string, unknown> | undefined, {})];
      } else if (prop.type === 'object') {
        out[key] = synthesizeSchemaResponse(prop, {});
      } else if (prop.format === 'uuid') {
        out[key] = crypto.randomUUID();
      } else if (prop.format === 'email') {
        out[key] = 'sandbox.user@example.com';
      } else if (/token/i.test(key)) {
        out[key] = `sandbox_jwt_${crypto.randomUUID().slice(0, 12)}`;
      } else if (/id$/i.test(key)) {
        out[key] = `id_${crypto.randomUUID().slice(0, 8)}`;
      } else {
        const minL = typeof prop.minLength === 'number' ? prop.minLength : 0;
        const base = 'sandbox_val';
        out[key] = base.length >= minL ? base : base.padEnd(minL, 'x');
      }
    }
    return out;
  }
  return Object.keys(seed).length > 0 ? seed : { ok: true };
}

/**
 * Built-in Stateful OpenAPI Contract Sandbox for SRS-scanned projects (and dry-run demos).
 * Validates auth (401/403), path/query bounds, Ajv request schemas (400/422), resource existence (404),
 * and repeat transitions / unique constraints (409) so generated ISTQB test suites execute live without external servers.
 */
export function handleSpecSandboxRequest(spec: SpecRecord, req: Request, res: Response, subPath: string): void {
  const matched = matchOperation(spec, req.method, subPath);
  if (!matched) {
    res.status(404).json({ error: `No matching operation in "${spec.title}" for ${req.method} /${subPath}` });
    return;
  }

  const { op, pathParams } = matched;
  const state = getSandboxState(spec.id);
  const errCode = pickValidationStatus(op);

  // 1. Auth enforcement (401 / 403)
  if (op.authHeader && (op.responseStatuses.includes('401') || op.responseStatuses.includes('403'))) {
    const rawAuth = String(req.headers[op.authHeader.headerName.toLowerCase()] ?? '').trim();
    const tokenPart = rawAuth.replace(/^Bearer\s+/i, '').trim();
    if (!rawAuth || !tokenPart || /^(invalid|expired|malformed|bad|wrong|none|null|undefined)$/i.test(tokenPart)) {
      res.status(op.responseStatuses.includes('401') ? 401 : 403).json({
        error: 'Unauthorized: missing or invalid authentication token.',
      });
      return;
    }
    if (/forbidden|guest|idor|other_user/i.test(tokenPart) && op.responseStatuses.includes('403')) {
      res.status(403).json({ error: 'Forbidden: insufficient role permissions.' });
      return;
    }
  }

  // 2. Path parameter format & injection checks
  for (const pp of op.pathParams) {
    const val = pathParams[pp.name] ?? '';
    if (!val || isSuspiciousInjectionProbe(val)) {
      res.status(errCode).json({ error: `Invalid path parameter "${pp.name}".` });
      return;
    }
    if (pp.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)) {
      res.status(errCode).json({ error: `Path parameter "${pp.name}" must be a valid UUID.` });
      return;
    }
    if ((pp.type === 'integer' || pp.type === 'number') && !/^-?\d+(\.\d+)?$/.test(val)) {
      res.status(errCode).json({ error: `Path parameter "${pp.name}" must be numeric.` });
      return;
    }
  }

  // 3. Query parameter bounds & enum checks
  for (const qp of op.queryParams) {
    const rawQ = req.query[qp.name];
    if (rawQ === undefined || rawQ === null || rawQ === '') {
      if (qp.required) {
        res.status(errCode).json({ error: `Missing required query parameter "${qp.name}".` });
        return;
      }
      continue;
    }
    const strQ = String(rawQ);
    if (containsNullByte(strQ)) {
      res.status(errCode).json({ error: `Null byte rejected in query "${qp.name}".` });
      return;
    }
    if (qp.type === 'integer' || qp.type === 'number') {
      const num = Number(strQ);
      if (!Number.isFinite(num) || (qp.type === 'integer' && !Number.isInteger(num))) {
        res.status(errCode).json({ error: `Query "${qp.name}" must be ${qp.type}.` });
        return;
      }
      if (qp.minimum !== undefined && num < qp.minimum) {
        res.status(errCode).json({ error: `Query "${qp.name}" below minimum ${qp.minimum}.` });
        return;
      }
      if (qp.maximum !== undefined && num > qp.maximum) {
        res.status(errCode).json({ error: `Query "${qp.name}" above maximum ${qp.maximum}.` });
        return;
      }
    } else {
      if (qp.minLength !== undefined && strQ.length < qp.minLength) {
        res.status(errCode).json({ error: `Query "${qp.name}" shorter than minLength ${qp.minLength}.` });
        return;
      }
      if (qp.maxLength !== undefined && strQ.length > qp.maxLength) {
        res.status(errCode).json({ error: `Query "${qp.name}" exceeds maxLength ${qp.maxLength}.` });
        return;
      }
    }
    if (Array.isArray(qp.enum) && qp.enum.length > 0 && !qp.enum.map(String).includes(strQ)) {
      res.status(errCode).json({ error: `Query "${qp.name}" outside allowed enum values.` });
      return;
    }
  }

  // 4. Request body null-byte & Ajv JSON Schema validation
  if (containsNullByte(req.body)) {
    res.status(errCode).json({ error: 'Null-byte payload rejected.' });
    return;
  }
  if (op.requestBodySchema && ['POST', 'PUT', 'PATCH'].includes(op.method)) {
    const check = validatePayloadAgainstSchema(op.requestBodySchema, req.body ?? {});
    if (!check.valid) {
      res.status(errCode).json({ error: 'Schema validation failed', details: check.errors });
      return;
    }
  }

  // 5. 404 Non-existent resource check on parameterized paths
  if (op.pathParams.length > 0 && op.responseStatuses.includes('404')) {
    const primaryParam = op.pathParams[op.pathParams.length - 1];
    const idVal = pathParams[primaryParam.name] ?? '';
    const hasProducer = op.candidateLinks.some((l) => l.paramName === primaryParam.name);
    const looksExplicitNotFound =
      /^00000000-|^999999|not[-_]?found|non[-_]?existent|missing|unknown|deleted/i.test(idVal);

    if (looksExplicitNotFound || (hasProducer && !state.knownIds.has(idVal))) {
      res.status(404).json({ error: `Resource "${idVal}" not found.` });
      return;
    }
  }

  // 6. Stateful 409 Conflict checks (repeat /cancel or duplicate unique creation)
  if (op.method === 'POST' && op.path.endsWith('/cancel') && op.responseStatuses.includes('409')) {
    const targetId = Object.values(pathParams)[0] || 'default';
    if (state.cancelledIds.has(targetId)) {
      res.status(409).json({ error: `Resource "${targetId}" is already cancelled.` });
      return;
    }
    state.cancelledIds.add(targetId);
  } else if (op.method === 'POST' && op.hasConflict409 && req.body && typeof req.body === 'object') {
    const bodyObj = req.body as Record<string, unknown>;
    const uniqueCandidate = bodyObj.email ?? bodyObj.sku ?? bodyObj.username;
    if (typeof uniqueCandidate === 'string' && uniqueCandidate.trim()) {
      const set = state.uniqueValuesByOp.get(op.operationId) ?? new Set<string>();
      if (set.has(uniqueCandidate)) {
        res.status(409).json({ error: `Duplicate value "${uniqueCandidate}" conflicts with existing record.` });
        return;
      }
      set.add(uniqueCandidate);
      state.uniqueValuesByOp.set(op.operationId, set);
    }
  }

  // 7. Synthesize valid 2xx response & persist created IDs in sandbox state
  const successStatusStr =
    op.responseStatuses.find((s) => /^2\d\d$/.test(s)) || (op.method === 'POST' ? '201' : '200');
  const successCode = Number(successStatusStr);
  const respSchema = op.responseSchemas[successStatusStr];

  const bodySeed: Record<string, unknown> =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? { ...(req.body as Record<string, unknown>) }
      : {};

  for (const [pKey, pVal] of Object.entries(pathParams)) {
    bodySeed[pKey] = pVal;
    if (/id$/i.test(pKey) && bodySeed.id === undefined) {
      bodySeed.id = /^\d+$/.test(pVal) ? Number(pVal) : pVal;
    }
  }

  const payload = synthesizeSchemaResponse(respSchema, bodySeed);
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (/id$/i.test(k) && (typeof v === 'string' || typeof v === 'number')) {
        state.knownIds.add(String(v));
        state.recordsById.set(String(v), payload as Record<string, unknown>);
      }
    }
  }
  if (op.method === 'DELETE' && op.pathParams.length > 0) {
    const delId = pathParams[op.pathParams[op.pathParams.length - 1].name];
    if (delId) state.knownIds.delete(delId);
  }

  if (successCode === 204) {
    res.status(204).end();
    return;
  }
  res.status(successCode).json(payload);
}
