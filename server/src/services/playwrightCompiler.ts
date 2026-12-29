import { displaySpecVersion } from '../../../shared/specVersion.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildZip, type ZipEntry } from './xlsxBuilder.ts';
import type {
  ExecutionStep,
  PrerequisiteRecipe,
  SpecRecord,
  TestCase,
} from '../../../shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

function sanitizeFileSlug(input: string): string {
  return input.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'spec';
}

function sanitizeCommentText(input: unknown): string {
  return String(input ?? '')
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\*\//g, '* /')
    .trim();
}

function resolveEffectiveSteps(
  tc: TestCase,
  recipe?: PrerequisiteRecipe,
): { setupSteps: ExecutionStep[]; teardownSteps: ExecutionStep[] } {
  const setupSteps = tc.useRecipeSetup && recipe ? recipe.steps : tc.setupSteps;
  const teardownSteps =
    tc.teardownSteps.length > 0 ? tc.teardownSteps : recipe ? recipe.teardownSteps : [];
  return { setupSteps, teardownSteps };
}

/**
 * Compiles clean, idiomatic, zero-helper-dependency @playwright/test TypeScript code
 * for local VS Code maintenance (single test case or all tests of an API operation).
 */
export function compileReadablePlaywrightSpec(
  spec: SpecRecord,
  tests: TestCase[],
  recipes: PrerequisiteRecipe[],
  scopeLabel?: string,
): string {
  const recipeMap = new Map(recipes.map((r) => [r.operationId, r]));
  const activeTests = tests.filter((t) => t.enabled !== false);
  const suiteTitle = scopeLabel
    ? `${spec.title} (${displaySpecVersion(spec)}) — ${scopeLabel}`
    : `${spec.title} (${displaySpecVersion(spec)})`;

  const testBlocks = activeTests.map((tc) => {
    const recipe = recipeMap.get(tc.operationId);
    const { setupSteps, teardownSteps } = resolveEffectiveSteps(tc, recipe);
    const reqJson = JSON.stringify(tc.request);
    const hasUnresolvedPlaceholders = /\{\{(?!\$(?:runId|uniqueEmail|freshEmail|timestamp|randomUuid|uuid|randomInt)\b)[^}]+\}\}/.test(reqJson);
    const shouldRunSetup = !tc.useRecipeSetup
      ? setupSteps.length > 0
      : hasUnresolvedPlaceholders || (tc.category === 'POSITIVE' && setupSteps.length > 0);
    const activeSetup = shouldRunSetup ? setupSteps : [];

    const tags = [
      tc.category,
      tc.istqbTechnique ? `ISTQB:${tc.istqbTechnique}` : '',
      ...(tc.requirementIds ?? []),
    ]
      .filter(Boolean)
      .join(' · ');

    const setupCode = activeSetup
      .map(
        (step, idx) => `      await test.step(${JSON.stringify(`Setup ${idx + 1}: ${step.label} (${step.method} ${step.path})`)}, async () => {
        const { res } = await sendStep(request, vars, ${JSON.stringify(step.method)}, ${JSON.stringify(step.path)}, ${JSON.stringify(step.query ?? undefined)}, ${JSON.stringify(step.headers ?? undefined)}, ${JSON.stringify(step.body ?? undefined)});
        ${step.expectedStatus ? `expect(res.status()).toBe(${step.expectedStatus});` : 'expect(res.status()).toBeLessThan(400);'}
        const body = await safeJson(res);
        captureImplicitIds(res.status(), body, vars);
${(step.extractions ?? [])
  .map(
    (ext) =>
      `        vars[${JSON.stringify(ext.variableName)}] = readPath(body, ${JSON.stringify(ext.jsonPath)});`,
  )
  .join('\n')}
      });`,
      )
      .join('\n\n');

    const assertionLines = tc.assertions
      .map((a, idx) => {
        if (a.type === 'STATUS_CODE' && typeof a.expected === 'number') {
          return `        expect(res.status(), ${JSON.stringify(a.description)}).toBe(${a.expected});`;
        }
        if (a.type === 'STATUS_IN' && Array.isArray(a.expected)) {
          return `        expect(${JSON.stringify(a.expected)}, ${JSON.stringify(a.description)}).toContain(res.status());`;
        }
        if (a.type === 'JSON_PATH_EXISTS' && a.target) {
          return `        expect(readPath(body, ${JSON.stringify(a.target)}), ${JSON.stringify(a.description)}).toBeDefined();`;
        }
        if (a.type === 'JSON_PATH_EQUALS' && a.target) {
          return `        expect(readPath(body, ${JSON.stringify(a.target)}), ${JSON.stringify(a.description)}).toEqual(resolveVal(${JSON.stringify(a.expected)}, vars));`;
        }
        if (a.type === 'JSON_PATH_TYPE' && a.target && typeof a.expected === 'string') {
          return `        expect(valueMatchesType(readPath(body, ${JSON.stringify(a.target)}), ${JSON.stringify(a.expected)}), ${JSON.stringify(a.description)}).toBe(true);`;
        }
        if (a.type === 'JSON_PATH_NOT_EMPTY' && a.target) {
          return `        expect(readPath(body, ${JSON.stringify(a.target)}), ${JSON.stringify(a.description)}).toBeTruthy();`;
        }
        if (a.type === 'JSON_PATH_GT' && a.target && typeof a.expected === 'number') {
          return `        expect(Number(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBeGreaterThan(${a.expected});`;
        }
        if (a.type === 'JSON_PATH_GTE' && a.target && typeof a.expected === 'number') {
          return `        expect(Number(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBeGreaterThanOrEqual(${a.expected});`;
        }
        if (a.type === 'RESPONSE_TIME_MS_LT' && typeof a.expected === 'number') {
          return `        expect(latencyMs, ${JSON.stringify(a.description)}).toBeLessThan(${a.expected});`;
        }
        if (a.type === 'PATH_ID_EQUALS' && a.target && typeof a.expected === 'number') {
          return `        {
          const segments = new URL(url).pathname.split('/').filter(Boolean);
          const expectedSeg = segments.at(-${a.expected});
          expect(String(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBe(expectedSeg !== undefined ? decodeURIComponent(expectedSeg) : undefined);
        }`;
        }
        if (a.type === 'QUERY_LTE' && a.target && typeof a.expected === 'string') {
          return `        {
          const qLimit = Number(new URL(url).searchParams.get(${JSON.stringify(a.expected)}));
          expect(Number(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBeLessThanOrEqual(qLimit);
        }`;
        }
        if (a.type === 'PRODUCT_EQUALS' && a.target && Array.isArray(a.expected) && a.expected.length === 2) {
          return `        expect(Number(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBe(Number(readPath(body, ${JSON.stringify(a.expected[0])})) * Number(readPath(body, ${JSON.stringify(a.expected[1])})));`;
        }
        if (a.type === 'SUM_EQUALS' && a.target && Array.isArray(a.expected) && a.expected.length === 2) {
          return `        {
          const items_${idx} = (readPath(body, ${JSON.stringify(a.expected[0])}) as unknown[]) ?? [];
          const sum_${idx} = items_${idx}.reduce<number>((acc, it) => acc + Number(readPath(it, ${JSON.stringify(a.expected[1])}) ?? 0), 0);
          expect(Number(readPath(body, ${JSON.stringify(a.target)})), ${JSON.stringify(a.description)}).toBe(sum_${idx});
        }`;
        }
        if (a.type === 'JSON_SCHEMA' && a.expected && typeof a.expected === 'object') {
          const schemaObj = a.expected as { required?: string[]; properties?: Record<string, { type?: string }> };
          const reqKeys = Array.isArray(schemaObj.required) ? schemaObj.required : [];
          const propTypes = Object.entries(schemaObj.properties ?? {})
            .filter(([, p]) => typeof p?.type === 'string')
            .map(([k, p]) => [k, p.type as string] as const);
          if (reqKeys.length > 0 || propTypes.length > 0) {
            return `        assertJsonSchemaSubset(body, ${JSON.stringify(reqKeys)}, ${JSON.stringify(propTypes)});`;
          }
        }
        return `        // Assertion ${sanitizeCommentText(a.type)}: ${sanitizeCommentText(a.description)}`;
      })
      .join('\n');

    const teardownCode = (shouldRunSetup ? teardownSteps : [])
      .map(
        (step, idx) => `      await test.step(${JSON.stringify(`Teardown ${idx + 1}: ${step.label}`)}, async () => {
        await sendStep(request, vars, ${JSON.stringify(step.method)}, ${JSON.stringify(step.path)}, ${JSON.stringify(step.query ?? undefined)}, ${JSON.stringify(step.headers ?? undefined)}, ${JSON.stringify(step.body ?? undefined)});
      });`,
      )
      .join('\n');

    return `  test(${JSON.stringify(`${tc.stableId}: ${tc.title} [${tags}]`)}, async ({ request }) => {
    const vars = createVars();
    try {
${setupCode ? setupCode + '\n\n' : ''}      await test.step(${JSON.stringify(`Target: ${tc.request.method} ${tc.request.path}`)}, async () => {
        const { res, url, latencyMs } = await sendStep(request, vars, ${JSON.stringify(tc.request.method)}, ${JSON.stringify(tc.request.path)}, ${JSON.stringify(tc.request.query ?? undefined)}, ${JSON.stringify(tc.request.headers ?? undefined)}, ${JSON.stringify(tc.request.body ?? undefined)}, ${Boolean(tc.omitAuthHeader)});
        const body = await safeJson(res);
${assertionLines}
      });
    } finally {
${teardownCode || '      // No teardown steps required'}
    }
  });`;
  });

  return `import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { APIRequestContext, APIResponse } from '@playwright/test';

/**
 * Standalone Local Maintainable Playwright API Script
 * Generated by API TestBench — ${sanitizeCommentText(spec.title)} (${sanitizeCommentText(displaySpecVersion(spec))})
 * Run locally: PLAYWRIGHT_BASE_URL=${sanitizeCommentText(spec.baseUrl)} npx playwright test
 */
const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL || ${JSON.stringify(spec.baseUrl)}).replace(/\\/+$/, '');

function createVars(): Record<string, unknown> {
  const runId = \`\${Date.now().toString(36)}_\${crypto.randomUUID().slice(0, 6)}\`;
  return { $runId: runId, $uniqueEmail: \`test.\${runId}@example.com\` };
}

function evalMacro(k: string, vars: Record<string, unknown>): unknown {
  if (k === '$randomUuid' || k === '$uuid') return crypto.randomUUID();
  if (k === '$randomInt') return 100000 + Math.floor(Math.random() * 900000);
  if (k === '$timestamp') return Date.now();
  if (k === '$freshEmail') return \`test.\${Date.now().toString(36)}_\${crypto.randomUUID().slice(0, 6)}@example.com\`;
  return k in vars ? vars[k] : undefined;
}

function resolveVal(input: unknown, vars: Record<string, unknown>): unknown {
  if (typeof input === 'string') {
    const exact = input.match(/^\\{\\{([^}]+)\\}\\}$/);
    if (exact) {
      const m = evalMacro(exact[1].trim(), vars);
      if (m !== undefined) return m;
    }
    return input.replace(/\\{\\{([^}]+)\\}\\}/g, (raw, key: string) => {
      const m = evalMacro(key.trim(), vars);
      return m !== undefined ? String(m) : raw;
    });
  }
  if (Array.isArray(input)) return input.map((v) => resolveVal(v, vars));
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input as Record<string, unknown>).map(([k, v]) => [k, resolveVal(v, vars)]));
  }
  return input;
}

function readPath(payload: unknown, jsonPath: string): unknown {
  const clean = jsonPath.trim().replace(/^\\$\\.?/, '');
  if (!clean) return payload;
  const tokens: Array<string | number> = [];
  for (const m of clean.matchAll(/([^[.\\]]+)|\\[(\\d+)\\]/g)) {
    tokens.push(m[1] !== undefined ? m[1] : Number(m[2]));
  }
  let cur: unknown = payload;
  for (const tok of tokens) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[tok];
  }
  return cur;
}

function captureImplicitIds(status: number, body: unknown, vars: Record<string, unknown>): void {
  if (status >= 200 && status < 300 && body && typeof body === 'object' && !Array.isArray(body)) {
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      if (/id$/i.test(k) && (typeof v === 'string' || typeof v === 'number') && !(k in vars)) {
        vars[k] = v;
      }
    }
  }
}

function valueMatchesType(val: unknown, expectedType: string): boolean {
  if (expectedType === 'array') return Array.isArray(val);
  if (expectedType === 'integer') return typeof val === 'number' && Number.isInteger(val);
  if (expectedType === 'number') return typeof val === 'number' && Number.isFinite(val);
  if (expectedType === 'object') return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  return typeof val === expectedType;
}

function assertJsonSchemaSubset(body: unknown, reqKeys: string[], propTypes: ReadonlyArray<readonly [string, string]>): void {
  expect(Boolean(body) && typeof body === 'object' && !Array.isArray(body)).toBe(true);
  const obj = body as Record<string, unknown>;
  for (const reqKey of reqKeys) {
    expect(reqKey in obj, \`Schema required property \${reqKey}\`).toBe(true);
  }
  for (const [prop, typ] of propTypes) {
    if (obj[prop] !== undefined && obj[prop] !== null) {
      expect(valueMatchesType(obj[prop], typ), \`Property \${prop} must be \${typ}\`).toBe(true);
    }
  }
}

async function safeJson(res: APIResponse): Promise<unknown> {
  const txt = await res.text();
  try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
}

async function sendStep(
  request: APIRequestContext,
  vars: Record<string, unknown>,
  method: string,
  rawPath: string,
  query?: Record<string, string>,
  headers?: Record<string, string>,
  body?: unknown,
  omitAuth = false,
): Promise<{ res: APIResponse; url: string; latencyMs: number }> {
  const resolvedPath = String(resolveVal(rawPath, vars));
  const url = new URL(resolvedPath.startsWith('http') ? resolvedPath : \`\${BASE_URL}\${resolvedPath.startsWith('/') ? '' : '/'}\${resolvedPath}\`);
  if (query) {
    for (const [k, v] of Object.entries(resolveVal(query, vars) as Record<string, unknown>)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }
  const rawHeaders = (resolveVal(headers ?? {}, vars) as Record<string, string>) || {};
  const mergedHeaders: Record<string, string> = { Accept: 'application/json' };
  let contentType = '';
  for (const [hk, hv] of Object.entries(rawHeaders)) {
    if (omitAuth && /^authorization$/i.test(hk)) continue;
    if (/^content-type$/i.test(hk)) contentType = hv.toLowerCase();
    mergedHeaders[hk] = hv;
  }
  const resolvedBody = body !== undefined ? resolveVal(body, vars) : undefined;
  if (resolvedBody !== undefined && !contentType) {
    mergedHeaders['Content-Type'] = 'application/json';
    contentType = 'application/json';
  }
  const isForm = contentType.includes('application/x-www-form-urlencoded') && resolvedBody && typeof resolvedBody === 'object' && !Array.isArray(resolvedBody);
  const start = performance.now();
  const res = await request.fetch(url.toString(), {
    method,
    headers: mergedHeaders,
    ...(isForm
      ? { form: Object.fromEntries(Object.entries(resolvedBody as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, typeof v === 'number' || typeof v === 'boolean' ? v : String(v)])) }
      : { data: resolvedBody }),
    failOnStatusCode: false,
  });
  return { res, url: url.toString(), latencyMs: Math.round((performance.now() - start) * 100) / 100 };
}

test.describe(${JSON.stringify(suiteTitle)}, () => {
${testBlocks.join('\n\n')}
});
`;
}

/**
 * Generates clean, human-readable @playwright/test TypeScript code for a single TestCase (shown in Tab 2 UI).
 */
export function compileTestCasePlaywrightCode(
  tc: TestCase,
  spec: SpecRecord,
  recipe?: PrerequisiteRecipe,
  helperImportPath = '../../helpers/apiRuntime',
): string {
  const op = spec.operations.find((o) => o.operationId === tc.operationId);
  const { setupSteps, teardownSteps } = resolveEffectiveSteps(tc, recipe);

  const metaObj = {
    testCaseId: tc.id,
    stableId: tc.stableId,
    operationId: tc.operationId,
    category: tc.category,
    title: tc.title,
    useRecipeSetup: tc.useRecipeSetup,
  };

  return `import { test } from '@playwright/test';
import { runPlaywrightContractTest } from '${helperImportPath}';

/**
 * Generated by API TestBench
 * Spec: ${sanitizeCommentText(spec.title)} (${sanitizeCommentText(displaySpecVersion(spec))})
 * Operation: ${sanitizeCommentText(op ? `${op.method} ${op.path}` : tc.operationId)}
 * Lifecycle: ${sanitizeCommentText(tc.lifecycleStatus ?? 'VALIDATED')} • Validation: ${sanitizeCommentText(tc.validation?.status ?? 'VALIDATED')}
 */
test.describe(${JSON.stringify(`${tc.operationId} — ${op ? `${op.method} ${op.path}` : tc.request.path}`)}, () => {
  test(${JSON.stringify(`${tc.stableId}: ${tc.title} [${tc.category}]`)}, async ({ request }, testInfo) => {
    await runPlaywrightContractTest({
      request,
      testInfo,
      meta: ${JSON.stringify(metaObj, null, 6)},
      setupSteps: ${JSON.stringify(setupSteps, null, 6)},
      targetRequest: ${JSON.stringify(tc.request, null, 6)},
      assertions: ${JSON.stringify(tc.assertions, null, 6)},
      teardownSteps: ${JSON.stringify(teardownSteps, null, 6)},
    });
  });
});
`;
}

function buildRecipesFixtureCode(spec: SpecRecord, recipes: PrerequisiteRecipe[]): string {
  const entries = recipes.map((r) => [
    r.operationId,
    {
      recipeId: r.id,
      versionLabel: r.versionLabel,
      steps: r.steps,
      teardownSteps: r.teardownSteps,
    },
  ]);

  return `import type { RuntimeStep } from '../helpers/apiRuntime';

export interface RecipeFixture {
  recipeId: string;
  versionLabel: string;
  steps: RuntimeStep[];
  teardownSteps: RuntimeStep[];
}

// Single-point maintainable Prerequisite Recipes for ${sanitizeCommentText(spec.title)} (${sanitizeCommentText(displaySpecVersion(spec))})
export const recipes: Record<string, RecipeFixture> = ${JSON.stringify(Object.fromEntries(entries), null, 2)};
`;
}

function buildOperationSpecFileCode(
  spec: SpecRecord,
  operationId: string,
  opTests: TestCase[],
  recipe: PrerequisiteRecipe | undefined,
  helperImportPath: string,
  useFixturesImport: boolean,
): string {
  const op = spec.operations.find((o) => o.operationId === operationId);
  const headerLines = [
    `import { test } from '@playwright/test';`,
    `import { runPlaywrightContractTest } from '${helperImportPath}';`,
  ];
  if (useFixturesImport) {
    headerLines.push(`import { recipes } from './fixtures.recipes';`);
  }

  const testBlocks = opTests.map((tc) => {
    const { setupSteps, teardownSteps } = resolveEffectiveSteps(tc, recipe);
    const metaObj = {
      testCaseId: tc.id,
      stableId: tc.stableId,
      operationId: tc.operationId,
      category: tc.category,
      title: tc.title,
      useRecipeSetup: tc.useRecipeSetup,
    };

    const setupExpr =
      useFixturesImport && tc.useRecipeSetup && recipe
        ? `recipes[${JSON.stringify(tc.operationId)}]?.steps ?? []`
        : JSON.stringify(setupSteps, null, 6);
    const teardownExpr =
      useFixturesImport && tc.teardownSteps.length === 0 && recipe
        ? `recipes[${JSON.stringify(tc.operationId)}]?.teardownSteps ?? []`
        : JSON.stringify(teardownSteps, null, 6);

    return `  test(${JSON.stringify(`${tc.stableId}: ${tc.title} [${tc.category}]`)}, async ({ request }, testInfo) => {
    await runPlaywrightContractTest({
      request,
      testInfo,
      meta: ${JSON.stringify(metaObj, null, 6)},
      setupSteps: ${setupExpr},
      targetRequest: ${JSON.stringify(tc.request, null, 6)},
      assertions: ${JSON.stringify(tc.assertions, null, 6)},
      teardownSteps: ${teardownExpr},
    });
  });`;
  });

  return `${headerLines.join('\n')}

test.describe(${JSON.stringify(`${operationId} — ${op ? `${op.method} ${op.path}` : operationId}`)}, () => {
${testBlocks.join('\n\n')}
});
`;
}

export function compileSpecPlaywrightFiles(
  spec: SpecRecord,
  testCases: TestCase[],
  recipes: PrerequisiteRecipe[],
  outDir: string,
  helperImportPath = '../../helpers/apiRuntime',
): { outDir: string; files: string[] } {
  fs.mkdirSync(outDir, { recursive: true });
  // Remove stale .api.spec.ts files before emitting fresh compiled specs
  for (const existing of fs.readdirSync(outDir)) {
    if (existing.endsWith('.api.spec.ts') || existing === 'fixtures.recipes.ts') {
      fs.rmSync(path.join(outDir, existing), { force: true });
    }
  }

  const recipeMap = new Map(recipes.map((r) => [r.operationId, r]));
  const fixturesPath = path.join(outDir, 'fixtures.recipes.ts');
  fs.writeFileSync(
    fixturesPath,
    buildRecipesFixtureCode(spec, recipes).replace(
      `'../helpers/apiRuntime'`,
      `'${helperImportPath}'`,
    ),
    'utf-8',
  );

  const enabled = testCases.filter((tc) => tc.enabled !== false);
  const grouped = new Map<string, TestCase[]>();
  for (const tc of enabled) {
    const arr = grouped.get(tc.operationId) ?? [];
    arr.push(tc);
    grouped.set(tc.operationId, arr);
  }

  const writtenFiles: string[] = [fixturesPath];
  for (const [opId, opTests] of grouped.entries()) {
    const filePath = path.join(outDir, `${sanitizeFileSlug(opId)}.api.spec.ts`);
    const code = buildOperationSpecFileCode(
      spec,
      opId,
      opTests,
      recipeMap.get(opId),
      helperImportPath,
      true,
    );
    fs.writeFileSync(filePath, code, 'utf-8');
    writtenFiles.push(filePath);
  }

  return { outDir, files: writtenFiles };
}

/**
 * Packages a 100% standalone runnable @playwright/test API testing project into a .zip archive for CI/CD.
 */
export function exportPlaywrightSuiteZip(
  spec: SpecRecord,
  testCases: TestCase[],
  recipes: PrerequisiteRecipe[],
  options: { filterOperationIds?: string[] } = {},
): Buffer {
  const opFilter = options.filterOperationIds?.length ? new Set(options.filterOperationIds) : null;
  const filteredRecipes = opFilter ? recipes.filter((r) => opFilter.has(r.operationId)) : recipes;
  const recipeMap = new Map(filteredRecipes.map((r) => [r.operationId, r]));
  const enabled = testCases.filter(
    (tc) => tc.enabled !== false && (!opFilter || opFilter.has(tc.operationId)),
  );
  const grouped = new Map<string, TestCase[]>();
  for (const tc of enabled) {
    const arr = grouped.get(tc.operationId) ?? [];
    arr.push(tc);
    grouped.set(tc.operationId, arr);
  }

  const runtimeHelperPath = path.resolve(REPO_ROOT, 'playwright-suite/helpers/apiRuntime.ts');
  const runtimeHelperContent = fs.readFileSync(runtimeHelperPath, 'utf-8');
  const rootLock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const devDependencies: Record<string, string> = {};
  const packages: Record<string, unknown> = {};
  const pending = ['@playwright/test', 'ajv', 'ajv-formats'];
  for (const name of pending) {
    devDependencies[name] = rootLock.packages[`node_modules/${name}`].version;
  }
  while (pending.length) {
    const name = pending.pop()!;
    const key = `node_modules/${name}`;
    if (packages[key]) continue;
    const entry = rootLock.packages[key];
    if (!entry) throw new Error(`Missing dependency in package-lock.json: ${name}`);
    packages[key] = { ...entry, dev: true };
    pending.push(...Object.keys(entry.dependencies ?? {}), ...Object.keys(entry.optionalDependencies ?? {}));
  }

  const standalonePkg = {
    name: `playwright-api-suite-${sanitizeFileSlug((displaySpecVersion(spec) || 'api').toLowerCase())}`,
    version: '1.0.0',
    private: true,
    scripts: {
      test: 'playwright test',
      'test:report': 'playwright show-report',
    },
    devDependencies,
  };
  const standaloneLock = {
    name: standalonePkg.name,
    version: standalonePkg.version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: standalonePkg.name, version: standalonePkg.version, devDependencies }, ...packages },
  };

  const standaloneConfig = `import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './specs',
  testMatch: '**/*.api.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || ${JSON.stringify(spec.baseUrl)},
    extraHTTPHeaders: { Accept: 'application/json' },
  },
});
`;

  const ghWorkflow = `name: Playwright API Contract Tests

on:
  push:
    branches: [main]
  pull_request:

jobs:
  api-contract-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npx playwright test
        env:
          PLAYWRIGHT_BASE_URL: \${{ vars.PLAYWRIGHT_BASE_URL }}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: playwright-api-report
          path: playwright-report/
`;

  const readme = `# Playwright API Contract Test Suite — ${spec.title} (${displaySpecVersion(spec)})

Generated by **AI-Powered API Testing Platform** (4-Stage Pipeline: \`Generate -> Validate -> Execute -> Maintain\`).

## Quick Start (Zero Browser Download Required)
These tests use Playwright's \`APIRequestContext\` (\`{ request }\`) + \`Ajv\` OpenAPI JSON Schema validation — no Chromium binary is needed.

\`\`\`bash
npm ci
npm test
npx playwright show-report
\`\`\`

- **Operations covered:** ${grouped.size}
- **Enabled test cases:** ${enabled.length}
- **Shared setup fixtures:** \`specs/fixtures.recipes.ts\`
`;

  const entries: ZipEntry[] = [
    { name: 'package.json', data: Buffer.from(JSON.stringify(standalonePkg, null, 2), 'utf-8') },
    { name: 'package-lock.json', data: Buffer.from(JSON.stringify(standaloneLock, null, 2), 'utf-8') },
    { name: 'playwright.config.ts', data: Buffer.from(standaloneConfig, 'utf-8') },
    { name: 'README.md', data: Buffer.from(readme, 'utf-8') },
    { name: '.github/workflows/playwright-api.yml', data: Buffer.from(ghWorkflow, 'utf-8') },
    { name: 'helpers/apiRuntime.ts', data: Buffer.from(runtimeHelperContent, 'utf-8') },
    { name: 'helpers/responseRules.ts', data: fs.readFileSync(path.join(REPO_ROOT, 'playwright-suite/helpers/responseRules.ts')) },
    {
      name: 'specs/fixtures.recipes.ts',
      data: Buffer.from(buildRecipesFixtureCode(spec, filteredRecipes), 'utf-8'),
    },
  ];

  for (const [opId, opTests] of grouped.entries()) {
    const code = buildOperationSpecFileCode(
      spec,
      opId,
      opTests,
      recipeMap.get(opId),
      '../helpers/apiRuntime',
      true,
    );
    entries.push({
      name: `specs/${sanitizeFileSlug(opId)}.api.spec.ts`,
      data: Buffer.from(code, 'utf-8'),
    });
  }

  return buildZip(entries);
}
