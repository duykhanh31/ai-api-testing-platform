import crypto from 'node:crypto';
import type { PlatformStore, RunInputs, StoredForecast, StoredRegression } from '../db/sqlite.ts';
import type {
  ChangeDetectionMetrics, ImpactForecast, ParsedOperation, QaExpertImpactAdvisory,
  RegressionComparison, RegressionComparisonRow,
  SpecRecord, SrsDocumentRecord, StepExecutionTrace, TestCase, TestResultRecord,
} from '../../../shared/types.ts';
import { validatePayloadAgainstSchema } from './contractValidator.ts';
import { analyzeMaintenanceImpact, proposeSuiteAdaptation } from './maintenanceEngine.ts';
import { executeTestSuiteWithPlaywright } from './playwrightRunner.ts';
import { buildSkillBoundedPrompt } from './skillLoader.ts';
import {
  buildDependencyFootprint,
  runZeroCostAiStructuredJson,
  synthesizePrerequisiteRecipes,
  type ZeroCostAiCallOptions,
} from './testGenerator.ts';

export class RegressionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function hash(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function getSpec(store: PlatformStore, id: unknown): SpecRecord {
  const spec = typeof id === 'string' ? store.getSpec(id) : undefined;
  if (!spec) throw new RegressionError('Specification not found.', 404);
  return spec;
}

function enabledTests(inputs: RunInputs): TestCase[] {
  return inputs.tests.filter((test) => test.enabled && test.lifecycleStatus !== 'DEPRECATED').map((test) => {
    const recipe = inputs.recipes.find((item) => item.operationId === test.operationId);
    return {
      ...test,
      dependencyFootprint: buildDependencyFootprint({
        ...test, setupSteps: test.useRecipeSetup ? recipe?.steps ?? test.setupSteps : test.setupSteps,
        teardownSteps: test.teardownSteps.length > 0 ? test.teardownSteps : recipe?.teardownSteps ?? [],
      }, inputs.spec),
    };
  });
}

function baselineInputs(store: PlatformStore, baselineId: string) {
  const baseline = store.getBaseline(baselineId);
  if (!baseline) throw new RegressionError('Baseline snapshot not found.', 404);
  const recorded = store.getRunInputs(baseline.runId);
  const base: RunInputs = recorded ?? {
    spec: { ...baseline.snapshot.spec, rawSpec: {} },
    tests: baseline.snapshot.testCases,
    recipes: baseline.snapshot.recipes,
  };
  return { baseline, base: { ...base, tests: enabledTests(base) }, recorded: Boolean(recorded) };
}

export function analyzeRegression(store: PlatformStore, baselineId: string, targetSpecId: unknown) {
  const { base } = baselineInputs(store, baselineId);
  const target = getSpec(store, targetSpecId);
  if (base.spec.id === target.id) throw new RegressionError('Select a different target specification.');
  return analyzeMaintenanceImpact(base.spec, target, base.tests);
}

export function lockForecast(
  store: PlatformStore,
  input: { baselineId?: unknown; targetSpecId?: unknown; selectedTestIds?: unknown; notes?: unknown },
): ImpactForecast {
  if (typeof input.baselineId !== 'string') throw new RegressionError('Select a baseline snapshot.');
  const { baseline, base, recorded } = baselineInputs(store, input.baselineId);
  const target = getSpec(store, input.targetSpecId);
  if (base.spec.id === target.id) throw new RegressionError('Select a different target specification.');
  if (new Set(base.tests.map((test) => test.stableId)).size !== base.tests.length) {
    throw new RegressionError('Baseline test identifiers must be unique. Resolve duplicates and record a new baseline.');
  }
  const submitted = input.selectedTestIds;
  if (!Array.isArray(submitted) || submitted.length === 0 || submitted.some((id) => typeof id !== 'string')) {
    throw new RegressionError('Select at least one test from the baseline.');
  }
  const submittedIds = new Set(submitted);
  const selectedTestIds = base.tests.filter((test) => submittedIds.has(test.id)).map((test) => test.id);
  if (selectedTestIds.length !== submittedIds.size) throw new RegressionError('Selection contains tests outside the baseline.');
  const analysis = analyzeMaintenanceImpact(base.spec, target, base.tests);
  const affected = analysis.impacts.filter((impact) => impact.classification !== 'UNAFFECTED');
  const forecast: ImpactForecast = {
    id: crypto.randomUUID(),
    baselineId: baseline.id,
    baselineRunId: baseline.runId,
    baseSpecId: base.spec.id,
    targetSpecId: target.id,
    baseTitle: baseline.name,
    targetTitle: target.title,
    targetBaseUrl: target.baseUrl,
    analysis,
    selectedTestIds,
    selectionMode: selectedTestIds.length === base.tests.length ? 'FULL_REGRESSION'
      : selectedTestIds.length === affected.length && affected.every((item) => submittedIds.has(item.testCaseId))
        ? 'AFFECTED_ONLY' : 'CUSTOM',
    notes: typeof input.notes === 'string' ? input.notes.trim().slice(0, 2000) : '',
    lockedAt: new Date().toISOString(),
    specDiffHash: hash([base.spec.operations, target.operations, analysis.diff, base.tests, base.recipes]),
    probeTestCount: base.tests.length,
    baselineInputsRecorded: recorded,
  };
  store.saveForecast({ forecast, base, target, baselineResults: baseline.snapshot.results });
  return forecast;
}

function operationFor(spec: SpecRecord, trace: StepExecutionTrace, baseOperationId: string | undefined) {
  return spec.operations.find((operation) => operation.operationId === baseOperationId &&
    operation.method === trace.resolvedRequest.method);
}

function schemaValidity(schema: Record<string, unknown> | undefined, value: unknown): boolean | undefined {
  if (!schema) return undefined;
  const result = validatePayloadAgainstSchema(schema, value);
  return result.errors.some((error) => error.startsWith('Schema compilation skipped:')) ? undefined : result.valid;
}

function schemaForStatus(operation: ParsedOperation, status: number) {
  return operation.responseSchemas[String(status)] ?? operation.responseSchemas[String(Math.floor(status / 100)) + 'XX'] ??
    operation.responseSchemas.default;
}

function declaresStatus(operation: ParsedOperation, status: number, includeDefault = true): boolean {
  return operation.responseStatuses.some((key) => key === String(status) ||
    key.toUpperCase() === String(Math.floor(status / 100)) + 'XX' || (includeDefault && key === 'default'));
}

function evidenceForStep(
  snapshot: StoredForecast,
  trace: StepExecutionTrace,
  originalTrace: StepExecutionTrace | undefined,
  operationId: string | undefined,
  allowsResponseEvidence: boolean,
): string | undefined {
  const response = trace.response;
  if (!response || response.status >= 500) return undefined;
  const before = operationFor(snapshot.base.spec, trace, operationId);
  if (!before) return undefined;
  const after = snapshot.target.operations.find((operation) => operation.method === before.method && operation.path === before.path);
  const endpoint = before.method + ' ' + before.path;
  if (!after && (response.status === 404 || response.status === 405 || response.status === 410)) {
    return endpoint + ' · HTTP ' + response.status + ' on a removed endpoint';
  }
  if (!after) return undefined;

  const oldStatus = originalTrace?.response?.status;
  const currentResponseValidity = schemaValidity(schemaForStatus(after, response.status), response.body);
  if (oldStatus && !declaresStatus(after, oldStatus, false) &&
      !declaresStatus(before, response.status, false) &&
      declaresStatus(after, response.status, false) &&
      currentResponseValidity !== false &&
      Math.floor(oldStatus / 100) === Math.floor(response.status / 100)) {
    return endpoint + ' · declared HTTP ' + oldStatus + ' → ' + response.status;
  }

  const request = trace.resolvedRequest.body;
  if ([400, 422].includes(response.status) && declaresStatus(after, response.status) &&
      schemaValidity(before.requestBodySchema, request) === true &&
      schemaValidity(after.requestBodySchema, request) === false) {
    return endpoint + ' · HTTP ' + response.status + ' for a request rejected by the updated schema';
  }

  const authHeader = after.authHeader?.headerName.toLowerCase();
  if (authHeader && oldStatus && oldStatus >= 200 && oldStatus < 300 &&
      authHeader !== before.authHeader?.headerName.toLowerCase() && [401, 403].includes(response.status) &&
      declaresStatus(after, response.status) &&
      !Object.keys(trace.resolvedRequest.headers).some((header) => header.toLowerCase() === authHeader)) {
    return endpoint + ' · HTTP ' + response.status + ' with the updated authentication header missing';
  }

  if (allowsResponseEvidence && declaresStatus(after, response.status) &&
      schemaValidity(schemaForStatus(before, response.status), response.body) === false &&
      currentResponseValidity === true) {
    return endpoint + ' · response matches the updated schema and fails the reference schema';
  }
  return undefined;
}

function getObservedImpact(
  snapshot: StoredForecast,
  test: TestCase,
  baseline: TestResultRecord | undefined,
  probe: TestResultRecord | undefined,
): { value: boolean | null; evidence?: string } {
  if (baseline?.verdict !== 'PASS' || !probe || baseline.teardownTrace.some((step) => !step.success)) {
    return { value: null };
  }
  for (const phase of ['setupTrace', 'teardownTrace'] as const) {
    for (const [index, trace] of probe[phase].entries()) {
      if (trace.success) continue;
      const evidence = evidenceForStep(snapshot, trace, baseline[phase][index], trace.operationId, false);
      if (evidence) return { value: true, evidence: trace.phase + ' · ' + evidence };
    }
  }

  if (probe.verdict === 'PASS') {
    return { value: probe.teardownTrace.every((trace) => trace.success) ? false : null };
  }
  if (probe.targetTrace) {
    const failed = probe.assertionOutcomes.filter((assertion) => !assertion.passed);
    const schemaOnly = failed.length > 0 && failed.every((assertion) =>
      test.assertions.find((item) => item.id === assertion.assertionId)?.type === 'JSON_SCHEMA');
    const evidence = evidenceForStep(snapshot, probe.targetTrace, baseline.targetTrace, test.operationId, schemaOnly);
    if (evidence) return { value: true, evidence };
  }
  return { value: null };
}

function buildComparison(
  snapshot: StoredForecast,
  targetBaseUrl: string,
  probeRunId: string,
  probe: TestResultRecord[],
  adaptedRunId?: string,
  adapted: TestResultRecord[] = [],
): RegressionComparison {
  const baselineById = new Map(snapshot.baselineResults.map((item) => [item.testCaseId, item]));
  const probeById = new Map(probe.map((item) => [item.testCaseId, item]));
  const adaptedByStableId = new Map(adapted.map((item) => [item.stableId, item]));
  const selected = new Set(snapshot.forecast.selectedTestIds);
  const impacted = new Set(snapshot.forecast.analysis.impacts.filter((item) => item.classification !== 'UNAFFECTED')
    .map((item) => item.testCaseId));
  const removed = new Set(snapshot.forecast.analysis.diff.removedOperations.map((operation) => operation.operationId));
  const modified = new Set(snapshot.forecast.analysis.diff.modifiedOperations
    .map((operation) => operation.baseOperationId ?? operation.operationId));
  const rows: RegressionComparisonRow[] = snapshot.base.tests.map((test) => {
    const baseline = baselineById.get(test.id);
    const original = probeById.get(test.id);
    const current = adaptedByStableId.get(test.stableId);
    adaptedByStableId.delete(test.stableId);
    const observed = getObservedImpact(snapshot, test, baseline, original);
    const outcome = current?.verdict === 'PASS' && observed.value === true ? 'HEALED_PASS'
      : current?.verdict === 'FAIL' && current.targetTrace?.response && baseline?.verdict === 'PASS' &&
          (current.targetTrace.response.status >= 500 || original?.verdict === 'PASS') ? 'TRUE_REGRESSION'
      : current && current.verdict !== 'PASS' ? 'UNVERIFIED'
      : observed.value === true && removed.has(test.operationId) ? 'DEPRECATED'
      : observed.value === true ? 'INTENTIONAL_BREAKING'
      : original?.verdict === 'FAIL' && original.targetTrace?.response && baseline?.verdict === 'PASS' &&
          (original.targetTrace.response.status >= 500 || (!modified.has(test.operationId) && !removed.has(test.operationId)))
        ? 'TRUE_REGRESSION'
      : observed.value === false ? 'UNCHANGED_PASS'
      : 'UNVERIFIED';
    return {
      stableId: test.stableId, title: test.title, selected: selected.has(test.id),
      forecastImpact: impacted.has(test.id), observedImpact: observed.value,
      baselineVerdict: baseline?.verdict, probeVerdict: original?.verdict, adaptedVerdict: current?.verdict,
      outcome, evidence: observed.evidence ?? current?.failureReason ?? original?.failureReason,
    };
  });
  const count = (prediction: boolean, observed: boolean) =>
    rows.filter((row) => row.forecastImpact === prediction && row.observedImpact === observed).length;
  const tp = count(true, true);
  const fp = count(true, false);
  const fn = count(false, true);
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const f1 = 2 * tp + fp + fn > 0 ? 2 * tp / (2 * tp + fp + fn) : null;
  const unverified = rows.filter((row) => row.observedImpact === null).length;
  const adaptedOpIds = new Set(adapted.map((item) => item.operationId));
  for (const current of adaptedByStableId.values()) {
    rows.push({
      stableId: current.stableId, title: current.title, selected: false, forecastImpact: false, observedImpact: null,
      adaptedVerdict: current.verdict, outcome: current.verdict === 'PASS' ? 'NEW_ENDPOINT_PASS'
        : current.verdict === 'FAIL' && current.targetTrace?.response ? 'NEW_ENDPOINT_FAIL' : 'UNVERIFIED',
      evidence: current.failureReason,
    });
  }

  // Tier 1: Contract Change-Level Detection Metrics (Detected vs Missed Changes across modified/removed/added operations)
  const missedDetails: string[] = [];
  const { diff, changeImpacts } = snapshot.forecast.analysis;
  let totalChanges = 0;
  let detectedChanges = 0;

  for (const modOp of diff.modifiedOperations) {
    totalChanges += 1;
    const baseOpId = modOp.baseOperationId ?? modOp.operationId;
    const opRows = changeImpacts.filter((c) => c.operationId === baseOpId);
    const hasMappedTest = opRows.some((c) => c.direct.length + c.setup.length + c.teardown.length > 0);
    if (hasMappedTest) {
      detectedChanges += 1;
    } else {
      missedDetails.push(`${modOp.method} ${modOp.path} (${baseOpId}): modified contract has zero mapped baseline tests`);
    }
  }
  for (const remOp of diff.removedOperations) {
    totalChanges += 1;
    const opRows = changeImpacts.filter((c) => c.operationId === remOp.operationId);
    const hasMappedTest = opRows.some((c) => c.direct.length + c.setup.length + c.teardown.length > 0);
    if (hasMappedTest) {
      detectedChanges += 1;
    } else {
      missedDetails.push(`${remOp.method} ${remOp.path} (${remOp.operationId}): removed endpoint has zero mapped baseline tests`);
    }
  }
  for (const addedOp of diff.addedOperations) {
    totalChanges += 1;
    if (!adaptedRunId || adaptedOpIds.has(addedOp.operationId)) {
      detectedChanges += 1;
    } else {
      missedDetails.push(`${addedOp.method} ${addedOp.path} (${addedOp.operationId}): added endpoint has no executed test in adapted run`);
    }
  }
  const missedChanges = totalChanges - detectedChanges;
  const changeMetrics: ChangeDetectionMetrics = {
    totalChanges,
    detectedChanges,
    missedChanges,
    changeCoveragePct: totalChanges > 0 ? Math.round((detectedChanges / totalChanges) * 1000) / 10 : 100,
    missedDetails,
  };

  return {
    forecastId: snapshot.forecast.id, targetBaseUrl, probeRunId, adaptedRunId,
    generatedAt: new Date().toISOString(),
    benchmarkSourceLabel: `${snapshot.forecast.baseTitle} → ${snapshot.forecast.targetTitle}`,
    rows,
    accuracy: { truePositives: tp, falsePositives: fp, falseNegatives: fn, trueNegatives: count(false, false),
      unverified, precision, recall, f1 },
    changeMetrics,
  };
}

async function execute(inputs: RunInputs, targetBaseUrl: string) {
  return executeTestSuiteWithPlaywright(inputs.spec, inputs.tests, inputs.recipes,
    { targetBaseUrl, persistCompiled: false });
}

export async function probeTarget(store: PlatformStore, snapshot: StoredForecast, url: unknown) {
  if (store.getRegression(snapshot.forecast.id)) throw new RegressionError('This forecast already has probe evidence.', 409);
  getSpec(store, snapshot.base.spec.id);
  getSpec(store, snapshot.target.id);
  let parsed: URL;
  try {
    parsed = new URL(typeof url === 'string' && url.trim() ? url : snapshot.forecast.targetBaseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error();
    }
  } catch {
    throw new RegressionError('Enter an HTTP(S) base URL without credentials, query or fragment.');
  }
  const targetBaseUrl = parsed.toString().replace(/\/+$/, '');
  const { run, results, htmlReportDir } = await execute(snapshot.base, targetBaseUrl);
  const comparison = buildComparison(snapshot, targetBaseUrl, run.id, results);
  store.transaction(() => {
    store.saveTestRun(run, results, htmlReportDir, snapshot.base);
    store.saveRegression(snapshot.forecast.id, { comparison });
  });
  return comparison;
}

function targetState(store: PlatformStore, id: string) {
  getSpec(store, id);
  const tests = store.listTestCases(id);
  const recipes = store.listRecipes(id);
  return { tests, recipes, fingerprint: hash([tests, recipes]) };
}

export function previewAdaptation(store: PlatformStore, snapshot: StoredForecast, state: StoredRegression) {
  if (state.appliedPreviewId) throw new RegressionError('The adaptation has already been applied.', 409);
  const target = targetState(store, snapshot.target.id);
  const selected = new Set(snapshot.forecast.selectedTestIds);
  const sourceTests = snapshot.base.tests.filter((test) => selected.has(test.id));
  const recipesByOperation = new Map(synthesizePrerequisiteRecipes(snapshot.target).map((recipe) => [recipe.operationId, recipe]));
  for (const recipe of target.recipes) recipesByOperation.set(recipe.operationId, recipe);
  const plan = proposeSuiteAdaptation(snapshot.base.spec, snapshot.target, sourceTests, [...recipesByOperation.values()], true);
  const existingByStable = new Map(target.tests.map((test) => [test.stableId, test]));
  const originalByStable = new Map(snapshot.base.tests.map((test) => [test.stableId, test]));
  const newOperations = new Map(snapshot.forecast.analysis.diff.addedOperations.map((operation) => [operation.operationId, operation]));
  plan.testCases = plan.testCases.map((test) => {
    const newOperation = newOperations.get(test.operationId);
    const candidate = newOperation && originalByStable.has(test.stableId)
      ? { ...test, stableId: test.stableId + '-' + hash([newOperation.method, newOperation.path]).slice(0, 8) }
      : test;
    const existing = existingByStable.get(candidate.stableId);
    if (existing?.source === 'MANUAL' || existing?.lifecycleStatus === 'APPROVED') return existing;
    return existing ? { ...candidate, id: existing.id, createdAt: existing.createdAt } : candidate;
  });
  plan.validatedCount = plan.testCases.filter((test) => test.validation?.valid && test.enabled).length;
  const recipeIds = new Set(plan.testCases.map((test) => test.recipeId));
  plan.recipes = plan.recipes.filter((recipe) => recipeIds.has(recipe.id));
  const preview = { id: crypto.randomUUID(), plan, targetFingerprint: target.fingerprint };
  store.saveRegression(snapshot.forecast.id, { ...state, preview });
  return preview;
}

export function applyAdaptation(store: PlatformStore, snapshot: StoredForecast, state: StoredRegression, previewId: unknown) {
  const preview = state.preview;
  if (!preview || preview.id !== previewId) throw new RegressionError('Review the current adaptation preview first.', 409);
  if (state.appliedPreviewId === preview.id) return;
  if (targetState(store, snapshot.target.id).fingerprint !== preview.targetFingerprint) {
    throw new RegressionError('Target tests or recipes changed. Generate a fresh preview.', 409);
  }
  store.transaction(() => {
    const validated = preview.plan.testCases.filter((test) => test.validation?.valid && test.enabled);
    if (!validated.length) throw new RegressionError('No validated and enabled changes can be applied.', 409);
    const recipeIds = new Set(validated.map((test) => test.recipeId));
    store.saveRecipes(preview.plan.recipes.filter((recipe) => recipeIds.has(recipe.id)));
    for (const test of validated) {
      if (test.source === 'MANUAL' || test.lifecycleStatus === 'APPROVED') {
        if (store.getTestCase(test.id)) continue;
      }
      store.upsertTestCase(test);
    }
    store.saveRegression(snapshot.forecast.id, { ...state, appliedPreviewId: preview.id });
  });
}

export async function runAdaptation(store: PlatformStore, snapshot: StoredForecast, state: StoredRegression) {
  if (state.comparison.adaptedRunId) return state.comparison;
  if (!state.preview || state.appliedPreviewId !== state.preview.id) {
    throw new RegressionError('Review and apply the adaptation before running it.', 409);
  }
  getSpec(store, snapshot.target.id);
  const original = store.getTestRunWithResults(state.comparison.probeRunId);
  if (!original) throw new RegressionError('The original probe evidence is unavailable.', 409);
  const tests = state.preview.plan.testCases.filter((test) =>
    test.enabled && test.lifecycleStatus !== 'DEPRECATED' && test.validation?.valid);
  if (!tests.length) throw new RegressionError('No validated and enabled tests are available to run.', 409);
  const inputs = { spec: snapshot.target, tests, recipes: state.preview.plan.recipes };
  const { run, results, htmlReportDir } = await execute(inputs, state.comparison.targetBaseUrl);
  const comparison = buildComparison(snapshot, state.comparison.targetBaseUrl, original.run.id, original.results, run.id, results);
  store.transaction(() => {
    store.saveTestRun(run, results, htmlReportDir, inputs);
    store.saveRegression(snapshot.forecast.id, { ...state, comparison });
  });
  return comparison;
}

export function regressionMarkdown(forecast: ImpactForecast, comparison: RegressionComparison): string {
  const cell = (value: unknown) => String(value ?? '—').replace(/[|\r\n]/g, ' ');
  const pct = (value: number | null) => value === null ? '—' : (value * 100).toFixed(1) + '%';
  const score = comparison.accuracy;
  const tp = score.truePositives;
  const fp = score.falsePositives;
  const fn = score.falseNegatives;
  const tn = score.trueNegatives;
  const precFrac = tp + fp > 0 ? `${tp}/${tp + fp} (${pct(score.precision)})` : 'N/A (0/0)';
  const recFrac = tp + fn > 0 ? `${tp}/${tp + fn} (${pct(score.recall)})` : 'N/A (0/0)';
  const f1Frac = 2 * tp + fp + fn > 0 ? `${2 * tp}/${2 * tp + fp + fn} (${pct(score.f1)})` : 'N/A (0/0)';
  const cm = comparison.changeMetrics;
  const changeLine = cm
    ? `Contract Changes Covered: ${cm.detectedChanges}/${cm.totalChanges} (${cm.changeCoveragePct}%) · Missed Changes: ${cm.missedChanges}`
    : '';
  return [
    '# Regression comparison', '',
    'Source: ' + (comparison.benchmarkSourceLabel ?? `${forecast.baseTitle} → ${forecast.targetTitle}`),
    'Forecast ' + forecast.id + ' · ' + forecast.lockedAt,
    'Baseline run ' + forecast.baselineRunId, 'Probe run ' + comparison.probeRunId,
    'Adapted run ' + (comparison.adaptedRunId ?? 'Pending'), 'Target ' + comparison.targetBaseUrl, '',
    ...(changeLine ? [changeLine] : []),
    `Precision ${precFrac} · Recall ${recFrac} · F1 ${f1Frac}`,
    `Confusion Matrix — TP ${tp} · FP ${fp} · FN ${fn} · TN ${tn} · Unverified ${score.unverified}`, '',
    '| Test | Forecast | Selected | Baseline | Probe | Adapted | Outcome | Evidence |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...comparison.rows.map((row) => '| ' + [
      row.stableId, row.forecastImpact ? 'Affected' : '—', row.selected ? 'Yes' : '—',
      row.baselineVerdict, row.probeVerdict, row.adaptedVerdict, row.outcome, row.evidence,
    ].map(cell).join(' | ') + ' |'), '',
    '## Contract changes', '',
    '| Operation | Field | Change | Direct | Setup | Teardown |',
    '| --- | --- | --- | --- | --- | --- |',
    ...forecast.analysis.changeImpacts.map((row) => '| ' + [
      row.operationId, row.field, row.summary, row.direct.join(', '), row.setup.join(', '), row.teardown.join(', '),
    ].map(cell).join(' | ') + ' |'), '',
  ].join('\n');
}

export function regressionHtml(forecast: ImpactForecast, comparison: RegressionComparison): string {
  const escape = (value: unknown) => String(value ?? '—').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  const table = (headers: string[], rows: unknown[][]) => `<div class="table"><table>
    <thead><tr>${headers.map((label) => `<th scope="col">${escape(label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
  const pct = (value: number | null) => value === null ? '—' : (value * 100).toFixed(1) + '%';
  const score = comparison.accuracy;
  const tp = score.truePositives;
  const fp = score.falsePositives;
  const fn = score.falseNegatives;
  const tn = score.trueNegatives;
  const precFrac = tp + fp > 0 ? `${tp}/${tp + fp} (${pct(score.precision)})` : 'N/A (0/0)';
  const recFrac = tp + fn > 0 ? `${tp}/${tp + fn} (${pct(score.recall)})` : 'N/A (0/0)';
  const f1Frac = 2 * tp + fp + fn > 0 ? `${2 * tp}/${2 * tp + fp + fn} (${pct(score.f1)})` : 'N/A (0/0)';
  const cm = comparison.changeMetrics;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>Regression comparison</title>
    <style>
      body{font:14px/1.5 system-ui;color:#162438;background:#f5f7fb;margin:0}
      main{max-width:1320px;margin:auto;padding:clamp(16px,4vw,48px)}
      h1{font-size:2rem;margin:0} h2{margin-top:2rem}
      dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px}dd{margin:0;overflow-wrap:anywhere}
      .scores{background:#e8effa;border-radius:8px;padding:14px}
      .table{background:white;overflow:auto;border:1px solid #cbd5e1;border-radius:8px}
      table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px 10px;vertical-align:top;border-bottom:1px solid #e2e8f0}
      th{background:#eef3fa}tr:last-child td{border-bottom:0}td:first-child{font-family:ui-monospace,monospace}
    </style></head><body><main>
    <h1>Regression comparison</h1>
    <p>${escape(comparison.benchmarkSourceLabel ?? `${forecast.baseTitle} → ${forecast.targetTitle}`)}</p>
    <dl><dt>Forecast locked</dt><dd>${escape(forecast.lockedAt)}</dd>
      <dt>Target</dt><dd>${escape(comparison.targetBaseUrl)}</dd>
      <dt>Baseline run</dt><dd>${escape(forecast.baselineRunId)}</dd>
      <dt>Probe run</dt><dd>${escape(comparison.probeRunId)}</dd>
      <dt>Adapted run</dt><dd>${escape(comparison.adaptedRunId ?? 'Pending')}</dd></dl>
    <p class="scores">${cm ? `Contract Changes Covered: <strong>${cm.detectedChanges}/${cm.totalChanges}</strong> · Missed Changes: <strong>${cm.missedChanges}</strong><br>` : ''}Precision <strong>${escape(precFrac)}</strong> · Recall <strong>${escape(recFrac)}</strong> · F1 <strong>${escape(f1Frac)}</strong><br>
      Confusion Matrix — TP ${tp} · FP ${fp} · FN ${fn} · TN ${tn} · Unverified ${score.unverified}</p>
    <h2>Outcomes</h2>
    ${table(['Test', 'Forecast', 'Selected', 'Baseline', 'Probe', 'Adapted', 'Assessment', 'Evidence'],
      comparison.rows.map((row) => [row.stableId, row.forecastImpact ? 'Affected' : '—', row.selected ? 'Yes' : '—',
        row.baselineVerdict, row.probeVerdict, row.adaptedVerdict, row.outcome, row.evidence]))}
    <h2>Contract changes</h2>
    ${table(['Operation', 'Field', 'Change', 'Direct', 'Setup', 'Teardown'], forecast.analysis.changeImpacts.map((row) =>
      [row.operationId, row.field, row.summary, row.direct.join(', '), row.setup.join(', '), row.teardown.join(', ')]))}
    </main></body></html>`;
}

export interface ExpertImpactOptions extends ZeroCostAiCallOptions {
  lang?: 'en' | 'vi';
  baseSrs?: SrsDocumentRecord | null;
  targetSrs?: SrsDocumentRecord | null;
}

export async function generateExpertImpactAdvisory(
  snapshot: StoredForecast,
  comparison?: RegressionComparison,
  aiOptions: ExpertImpactOptions = {},
): Promise<QaExpertImpactAdvisory> {
  const isVi = aiOptions.lang === 'vi';
  const { analysis } = snapshot.forecast;
  const falsePositiveWarnings: string[] = [];
  const adaptationTips: Array<{ operationId: string; advice: string }> = [];

  for (const modOp of analysis.diff.modifiedOperations) {
    for (const ch of modOp.changes) {
      if (ch.changeType === 'CONSTRAINT_CHANGED' && /\b(maximum|minimum|maxLength|minLength)\b/.test(ch.summary)) {
        falsePositiveWarnings.push(
          isVi
            ? `${modOp.operationId} (${ch.summary}): Phân tích tĩnh đánh dấu mọi test có gửi trường "${ch.field}". Các ca có giá trị thực nằm trong biên mới vẫn PASS khi chạy thật (tính là False Positive an toàn).`
            : `${modOp.operationId} (${ch.summary}): Static touchpoint analysis flags every test sending "${ch.field}". Tests whose concrete values remain inside the narrowed bound will still PASS at runtime (counted as safe False Positives).`,
        );
      }
      if (ch.changeType === 'ADDED_REQUIRED') {
        const ci = analysis.changeImpacts.find((c) => c.operationId === modOp.operationId && c.field === ch.field);
        const transitiveNote =
          ci && ci.setup.length > 0
            ? isVi
              ? ` Đồng thời cập nhật bước setup dùng chung cho các test phụ thuộc [${ci.setup.join(', ')}] để tránh SETUP_ERROR.`
              : ` Also update prerequisite recipe for downstream tests [${ci.setup.join(', ')}] to prevent SETUP_ERROR.`
            : '';
        adaptationTips.push({
          operationId: modOp.operationId,
          advice: isVi
            ? `Bổ sung trường ${ch.location} bắt buộc mới "${ch.field}" trong payload V2.${transitiveNote}`
            : `Populate newly required ${ch.location} field "${ch.field}" in V2 payloads.${transitiveNote}`,
        });
      } else if (ch.location === 'status' || ch.location === 'response') {
        adaptationTips.push({
          operationId: modOp.operationId,
          advice: isVi
            ? `Cập nhật assertion phản hồi khớp với hợp đồng V2 mới (${ch.summary}).`
            : `Align response assertions with updated V2 contract (${ch.summary}).`,
        });
      }
    }
  }

  for (const added of analysis.diff.addedOperations) {
    adaptationTips.push({
      operationId: added.operationId,
      advice: isVi
        ? `Sinh mới và chạy bộ test hợp đồng ISTQB cho endpoint mới thêm ${added.method} ${added.path}.`
        : `Generate and run new ISTQB contract tests for newly added endpoint ${added.method} ${added.path}.`,
    });
  }

  // Correlate SRS Requirement Impact (both API changes impacting V1 SRS requirements and V1->V2 SRS delta)
  const changedOpIds = new Set<string>([
    ...analysis.diff.modifiedOperations.map((m) => m.baseOperationId ?? m.operationId),
    ...analysis.diff.modifiedOperations.map((m) => m.operationId),
    ...analysis.diff.removedOperations.map((r) => r.operationId),
  ]);
  const changedPaths = new Set<string>([
    ...analysis.diff.modifiedOperations.map((m) => m.path.toLowerCase()),
    ...analysis.diff.removedOperations.map((r) => r.path.toLowerCase()),
  ]);

  const affectedBaseRequirements: Array<{ code: string; title: string; operationId: string }> = [];
  for (const req of aiOptions.baseSrs?.requirements ?? []) {
    const matchedManual = (req.manualOperationIds ?? []).find((id) => changedOpIds.has(id));
    const matchedPathOp =
      !matchedManual && req.expectedPathPattern && changedPaths.has(req.expectedPathPattern.toLowerCase())
        ? analysis.diff.modifiedOperations.find((m) => m.path.toLowerCase() === req.expectedPathPattern!.toLowerCase())?.operationId ??
          analysis.diff.removedOperations.find((r) => r.path.toLowerCase() === req.expectedPathPattern!.toLowerCase())?.operationId
        : undefined;
    const matchedOp = matchedManual ?? matchedPathOp;
    if (matchedOp) {
      affectedBaseRequirements.push({ code: req.code, title: req.title, operationId: matchedOp });
      adaptationTips.push({
        operationId: `SRS:${req.code}`,
        advice: isVi
          ? `Yêu cầu nghiệp vụ "${req.title}" liên kết với API ${matchedOp} bị ảnh hưởng bởi thay đổi V1→V2 — cần kiểm chứng lại rule và chạy lại test liên kết.`
          : `Business requirement "${req.title}" mapped to ${matchedOp} is impacted by V1→V2 contract changes — re-verify its rules and linked tests.`,
      });
    }
  }

  const addedV2Requirements: Array<{ code: string; title: string }> = [];
  const modifiedV2Requirements: Array<{ code: string; title: string }> = [];
  if (aiOptions.baseSrs && aiOptions.targetSrs) {
    const baseReqByCode = new Map(aiOptions.baseSrs.requirements.map((r) => [r.code, r]));
    for (const v2Req of aiOptions.targetSrs.requirements) {
      const prev = baseReqByCode.get(v2Req.code);
      if (!prev) {
        addedV2Requirements.push({ code: v2Req.code, title: v2Req.title });
        adaptationTips.push({
          operationId: `SRS:${v2Req.code}`,
          advice: isVi
            ? `Yêu cầu SRS mới ở V2 ("${v2Req.title}") — cần bổ sung test case ISTQB mới để phủ quy tắc nghiệp vụ này.`
            : `New V2 SRS requirement ("${v2Req.title}") — add dedicated ISTQB test cases covering this new rule.`,
        });
      } else if (
        prev.description.trim() !== v2Req.description.trim() ||
        prev.businessRules.join('|') !== v2Req.businessRules.join('|')
      ) {
        modifiedV2Requirements.push({ code: v2Req.code, title: v2Req.title });
        adaptationTips.push({
          operationId: `SRS:${v2Req.code}`,
          advice: isVi
            ? `Quy tắc nghiệp vụ của ${v2Req.code} ("${v2Req.title}") đã thay đổi giữa SRS V1→V2 — cần rà soát và cập nhật assertion tương ứng.`
            : `Business rules for ${v2Req.code} ("${v2Req.title}") changed between SRS V1→V2 — review and update corresponding assertions.`,
        });
      }
    }
  }

  const totalSrsImpacted =
    affectedBaseRequirements.length + addedV2Requirements.length + modifiedV2Requirements.length;

  if (comparison) {
    for (const row of comparison.rows) {
      if (row.forecastImpact && row.observedImpact === false) {
        falsePositiveWarnings.push(
          isVi
            ? `Ca "${row.stableId}" được dự báo chịu tác động do đổi ràng buộc trường, nhưng vẫn PASS khi chạy probe V2 vì payload cụ thể vẫn nằm trong ngưỡng V2.`
            : `Test "${row.stableId}" was forecast as impacted by a field constraint update, yet passed on V2 probe because its concrete payload remained valid under V2.`,
        );
      }
    }
  }

  if (falsePositiveWarnings.length === 0) {
    falsePositiveWarnings.push(
      isVi
        ? 'Không phát hiện bẫy False Positive do thu hẹp biên trong diff hợp đồng hiện tại.'
        : 'No tightened-bound False Positive traps detected in the current contract diff.',
    );
  }

  const riskLevel: QaExpertImpactAdvisory['riskLevel'] =
    analysis.diff.breakingCount >= 3 || analysis.summary.transitiveSetupImpact > 0
      ? 'HIGH'
      : analysis.diff.breakingCount > 0 || totalSrsImpacted > 0
        ? 'MEDIUM'
        : 'LOW';

  const srsSummaryClause =
    totalSrsImpacted > 0
      ? isVi
        ? ` và ${totalSrsImpacted} yêu cầu SRS bị ảnh hưởng/thay đổi`
        : ` and ${totalSrsImpacted} impacted/changed SRS requirement(s)`
      : '';
  let executiveSummary = isVi
    ? `Đánh giá Chuyên gia QA: Phát hiện ${analysis.diff.breakingCount} thay đổi phá vỡ hợp đồng (breaking), ${analysis.summary.directImpact} test ảnh hưởng trực tiếp, ${analysis.summary.transitiveSetupImpact} test ảnh hưởng gián tiếp qua setup${srsSummaryClause}.`
    : `Deterministic QA Expert Assessment: ${analysis.diff.breakingCount} breaking change(s), ${analysis.summary.directImpact} direct test impact(s), and ${analysis.summary.transitiveSetupImpact} transitive setup impact(s)${srsSummaryClause}.`;
  let usedAi = false;

  const hasAi = (aiOptions.apiKeys && aiOptions.apiKeys.length > 0) || Boolean(aiOptions.openAiBaseUrl);
  if (hasAi) {
    try {
      const langCode = isVi ? 'vi' : 'en';
      const srsImpact =
        totalSrsImpacted > 0
          ? { affectedBaseRequirements, addedV2Requirements, modifiedV2Requirements }
          : undefined;
      const payload = {
        outputLanguage: isVi ? 'Vietnamese (Tiếng Việt)' : 'English',
        diff: analysis.diff,
        impactSummary: analysis.summary,
        accuracy: comparison?.accuracy,
        changeMetrics: comparison?.changeMetrics,
        ...(srsImpact ? { srsImpact } : {}),
      };
      const guardrails = isVi
        ? [
            'MANDATORY LANGUAGE RULE: Write "executiveSummary", EVERY string in "falsePositiveWarnings", and EVERY "advice" in "adaptationTips" strictly in natural, concise Vietnamese (Tiếng Việt). Keep technical identifiers (operationId, stableId, REQ-*, SRS:*) intact.',
          ]
        : [];
      const skillPrompt = buildSkillBoundedPrompt('qa-expert-impact', payload, guardrails);
      const digestHash = hash([skillPrompt.skillHash, langCode, payload]).slice(0, 16);
      const aiRes = await runZeroCostAiStructuredJson(
        skillPrompt.prompt,
        {
          type: 'object',
          required: ['riskLevel', 'executiveSummary', 'falsePositiveWarnings', 'adaptationTips'],
          properties: {
            riskLevel: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
            executiveSummary: { type: 'string' },
            falsePositiveWarnings: { type: 'array', items: { type: 'string' } },
            adaptationTips: {
              type: 'array',
              items: {
                type: 'object',
                required: ['operationId', 'advice'],
                properties: {
                  operationId: { type: 'string' },
                  advice: { type: 'string' },
                },
              },
            },
          },
        },
        {
          ...aiOptions,
          cacheKey: `expert_impact:${langCode}:${skillPrompt.skillHash}:${digestHash}`,
          operationHash: digestHash,
          validateResponse: (raw) => {
            const obj = raw as unknown as { executiveSummary?: unknown; falsePositiveWarnings?: unknown[] };
            if (!obj || typeof obj.executiveSummary !== 'string' || !Array.isArray(obj.falsePositiveWarnings)) {
              throw new Error('Invalid QA expert advisory JSON.');
            }
          },
        },
      );
      const parsed = JSON.parse(aiRes.text) as {
        riskLevel: QaExpertImpactAdvisory['riskLevel'];
        executiveSummary: string;
        falsePositiveWarnings: string[];
        adaptationTips: Array<{ operationId: string; advice: string }>;
      };
      if (parsed.executiveSummary?.trim()) executiveSummary = parsed.executiveSummary.trim();
      if (parsed.falsePositiveWarnings?.length) {
        falsePositiveWarnings.splice(
          0,
          falsePositiveWarnings.length,
          ...Array.from(new Set([...falsePositiveWarnings, ...parsed.falsePositiveWarnings])),
        );
      }
      if (parsed.adaptationTips?.length) {
        const validOpIds = new Set([
          ...analysis.diff.modifiedOperations.map((m) => m.operationId),
          ...analysis.diff.addedOperations.map((a) => a.operationId),
          ...analysis.diff.removedOperations.map((r) => r.operationId),
          ...affectedBaseRequirements.map((r) => `SRS:${r.code}`),
          ...addedV2Requirements.map((r) => `SRS:${r.code}`),
          ...modifiedV2Requirements.map((r) => `SRS:${r.code}`),
        ]);
        adaptationTips.push(
          ...parsed.adaptationTips.filter(
            (tip) => tip && typeof tip.advice === 'string' && validOpIds.has(tip.operationId),
          ),
        );
      }
      usedAi = true;
    } catch {
      // Deterministic advisory remains authoritative
    }
  }

  return {
    forecastId: snapshot.forecast.id,
    riskLevel,
    executiveSummary,
    falsePositiveWarnings: Array.from(new Set(falsePositiveWarnings)),
    adaptationTips,
    skillRoleUsed: 'qa-expert-impact',
    usedAi,
    generatedAt: new Date().toISOString(),
  };
}
