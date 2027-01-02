import type {
  AiProvider,
  AiSettingsSummary,
  BaselineRecord,
  HealSuiteResult,
  ImpactForecast,
  IstqbCoverageReport,
  MaintenanceAnalysisReport,
  PrerequisiteRecipe,
  QaExpertImpactAdvisory,
  QaReviewReport,
  RegressionComparison,
  SpecRecord,
  SrsCoverageReport,
  SrsDocumentRecord,
  StepExecutionTrace,
  TestCase,
  TestResultRecord,
  TestRunRecord,
} from '../../shared/types';
import { displaySpecVersion } from '../../shared/specVersion';

export type CleanSpec = Omit<SpecRecord, 'rawSpec'>;
export type AdaptationPreview = { id: string; plan: HealSuiteResult };
export type ForecastDetail = {
  forecast: ImpactForecast;
  comparison?: RegressionComparison;
  preview?: AdaptationPreview;
  applied: boolean;
};

export function specLabel(spec: Pick<SpecRecord, 'title' | 'versionLabel' | 'specVersion'>): string {
  const label = displaySpecVersion(spec);
  return label ? `${spec.title} · ${label}` : spec.title;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${resp.status})`);
  }
  return data as T;
}

export const api = {
  getSettings: () => requestJson<AiSettingsSummary>('/api/settings'),

  saveSettings: (payload: {
    apiKey?: string;
    apiKeys?: string;
    model?: string;
    clearKey?: boolean;
    provider?: AiProvider;
    openAiBaseUrl?: string;
    openAiApiKey?: string;
    openAiModel?: string;
    clearCache?: boolean;
  }) =>
    requestJson<AiSettingsSummary>('/api/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listSpecs: () => requestJson<{ specs: CleanSpec[] }>('/api/specs'),

  importSpec: (payload: {
    url?: string;
    rawContent?: string;
    baseUrlOverride?: string;
    versionLabel?: string;
  }) =>
    requestJson<{ spec: CleanSpec; recipes: PrerequisiteRecipe[] }>('/api/specs/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importSrsAsProject: (payload: {
    rawContent: string;
    title?: string;
    baseUrlOverride?: string;
    versionLabel?: string;
  }) =>
    requestJson<{
      spec: CleanSpec;
      recipes: PrerequisiteRecipe[];
      srs: SrsDocumentRecord;
      scannedCount: number;
    }>('/api/specs/import-srs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSpecOperation: (
    specId: string,
    operationId: string,
    payload: { method?: string; path?: string },
  ) =>
    requestJson<{ spec: CleanSpec; recipes: PrerequisiteRecipe[] }>(
      `/api/specs/${specId}/operations/${encodeURIComponent(operationId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  updateSpec: (specId: string, payload: { baseUrl?: string; versionLabel?: string }) =>
    requestJson<{ spec: CleanSpec }>(`/api/specs/${specId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteSpec: (specId: string) =>
    requestJson<{ deleted: boolean }>(`/api/specs/${specId}`, { method: 'DELETE' }),

  listRecipes: (specId: string) =>
    requestJson<{ recipes: PrerequisiteRecipe[] }>(`/api/specs/${specId}/recipes`),

  updateRecipe: (recipeId: string, payload: Partial<PrerequisiteRecipe>) =>
    requestJson<{ recipe: PrerequisiteRecipe }>(`/api/recipes/${recipeId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  verifyRecipe: (recipeId: string, targetBaseUrl?: string) =>
    requestJson<{
      recipe: PrerequisiteRecipe;
      probe: {
        verified: boolean;
        traces: StepExecutionTrace[];
        extractedVariables: Record<string, unknown>;
        error?: string;
      };
    }>(`/api/recipes/${recipeId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ targetBaseUrl }),
    }),

  listTests: (specId: string) =>
    requestJson<{ testCases: TestCase[] }>(`/api/specs/${specId}/tests`),

  cloneV2SandboxSpec: (specId: string) =>
    requestJson<{ spec: CleanSpec; recipes: PrerequisiteRecipe[]; changesSummary: string[] }>(
      `/api/specs/${specId}/clone-v2-sandbox`,
      { method: 'POST' },
    ),

  generateTests: (
    specId: string,
    payload: {
      mode: 'HYBRID' | 'SCHEMA_ONLY' | 'AI_ONLY';
      operationIds?: string[];
      preserveExistingAi?: boolean;
      forceRefreshAi?: boolean;
      includeExtendedIstqb?: boolean;
    },
  ) =>
    requestJson<{
      testCases: TestCase[];
      recipes?: PrerequisiteRecipe[];
      usedAi: boolean;
      aiNote?: string;
    }>(`/api/specs/${specId}/tests/generate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSrs: (specId: string) =>
    requestJson<{
      srs: SrsDocumentRecord | null;
      coverageReport: SrsCoverageReport | null;
      reusableSrs?: { id: string; title: string; count: number } | null;
    }>(`/api/specs/${specId}/srs`),

  importSrs: (
    specId: string,
    payload: { rawContent?: string; title?: string; template?: 'minishop' | 'commerce' },
  ) =>
    requestJson<{ srs: SrsDocumentRecord; coverageReport: SrsCoverageReport; usedAi: boolean }>(
      `/api/specs/${specId}/srs`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  inheritSrs: (specId: string) =>
    requestJson<{ srs: SrsDocumentRecord; coverageReport: SrsCoverageReport }>(
      `/api/specs/${specId}/srs/inherit`,
      { method: 'POST' },
    ),

  updateSrsMappings: (
    specId: string,
    updates: Array<{
      requirementId: string;
      operationIds?: string[] | null;
      manualStatus?: 'MISSING_API' | 'NOT_APPLICABLE' | 'AUTO' | null;
      quickRule?: {
        kind: 'SUM_EQUALS' | 'PRODUCT_EQUALS' | 'STATE_409_AFTER' | 'FIELD_EQUALS' | 'FIELD_GTE';
        targetPath?: string;
        arrayPath?: string;
        itemValuePath?: string;
        leftPath?: string;
        rightPath?: string;
        postSetupOperationId?: string;
        expectedValue?: unknown;
        expectedStatus?: number;
        description?: string;
      } | null;
      clearQuickRules?: boolean;
    }>,
  ) =>
    requestJson<{ srs: SrsDocumentRecord; coverageReport: SrsCoverageReport }>(
      `/api/specs/${specId}/srs/mappings`,
      {
        method: 'PATCH',
        body: JSON.stringify({ updates }),
      },
    ),

  approveSrs: (specId: string, confirmLowPresence = false) =>
    requestJson<{ srs: SrsDocumentRecord; coverageReport: SrsCoverageReport }>(
      `/api/specs/${specId}/srs/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ confirmLowPresence }),
      },
    ),

  generateSrsGapTests: (specId: string) =>
    requestJson<{
      addedCount: number;
      testCases: TestCase[];
      coverageReport: SrsCoverageReport;
    }>(`/api/specs/${specId}/srs/generate-gap-tests`, { method: 'POST' }),

  getIstqbCoverage: (specId: string, extended = true, operationId?: string) =>
    requestJson<{ report: IstqbCoverageReport }>(
      `/api/specs/${specId}/istqb-coverage?extended=${extended ? 'true' : 'false'}${
        operationId && operationId !== 'ALL' ? `&operationId=${encodeURIComponent(operationId)}` : ''
      }`,
    ),

  runSeniorReview: (specId: string, opts?: { operationId?: string; lang?: 'en' | 'vi' }) =>
    requestJson<{ review: QaReviewReport }>(`/api/specs/${specId}/tests/senior-review`, {
      method: 'POST',
      body: JSON.stringify({
        operationId: opts?.operationId && opts.operationId !== 'ALL' ? opts.operationId : undefined,
        lang: opts?.lang,
      }),
    }),

  validateTests: (specId: string, autoFix = true) =>
    requestJson<{
      summary: { total: number; validCount: number; invalidCount: number; warningCount: number };
      testCases: TestCase[];
    }>(`/api/specs/${specId}/tests/validate`, {
      method: 'POST',
      body: JSON.stringify({ autoFix }),
    }),

  approveTests: (specId: string, testCaseIds?: string[]) =>
    requestJson<{ approvedCount: number; testCases: TestCase[] }>(
      `/api/specs/${specId}/tests/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ testCaseIds }),
      },
    ),

  getPlaywrightCode: (testId: string, format: 'readable' | 'runner' = 'readable') =>
    requestJson<{ fileName: string; format: string; code: string }>(
      `/api/tests/${testId}/playwright-code?format=${format}`,
    ),

  getOperationPlaywrightCode: (specId: string, operationId: string) =>
    requestJson<{ fileName: string; operationId: string; testCount: number; code: string }>(
      `/api/specs/${specId}/operations/${encodeURIComponent(operationId)}/playwright`,
    ),

  createTest: (specId: string, payload: Partial<TestCase>) =>
    requestJson<{ testCase: TestCase }>(`/api/specs/${specId}/tests`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTest: (testId: string, payload: Partial<TestCase>) =>
    requestJson<{ testCase: TestCase }>(`/api/tests/${testId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTest: (testId: string) =>
    requestJson<{ deleted: boolean }>(`/api/tests/${testId}`, { method: 'DELETE' }),

  importTestsJson: (specId: string, testCases: TestCase[]) =>
    requestJson<{ importedCount: number; testCases: TestCase[] }>(
      `/api/specs/${specId}/tests/import`,
      {
        method: 'POST',
        body: JSON.stringify({ testCases }),
      },
    ),

  runTests: (
    specId: string,
    payload: {
      targetBaseUrl?: string;
      testCaseIds?: string[];
      operationIds?: string[];
      engine?: 'PLAYWRIGHT' | 'IN_PROCESS';
    },
  ) =>
    requestJson<{ run: TestRunRecord; results: TestResultRecord[] }>(
      `/api/specs/${specId}/runs`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  listRuns: (specId: string) =>
    requestJson<{ runs: TestRunRecord[] }>(`/api/specs/${specId}/runs`),

  getRun: (runId: string) =>
    requestJson<{ run: TestRunRecord; results: TestResultRecord[] }>(`/api/runs/${runId}`),

  analyzeForecast: (baselineId: string, targetSpecId: string) =>
    requestJson<MaintenanceAnalysisReport>('/api/maintain/forecast-analysis', {
      method: 'POST',
      body: JSON.stringify({ baselineId, targetSpecId }),
    }),

  lockForecast: (baselineId: string, targetSpecId: string, selectedTestIds: string[], notes: string) =>
    requestJson<{ forecast: ImpactForecast }>('/api/maintain/forecasts', {
      method: 'POST',
      body: JSON.stringify({ baselineId, targetSpecId, selectedTestIds, notes }),
    }),

  listForecasts: () => requestJson<{ forecasts: ImpactForecast[] }>('/api/maintain/forecasts'),
  getForecast: (id: string) => requestJson<ForecastDetail>(`/api/maintain/forecasts/${id}`),
  probeForecast: (id: string, targetBaseUrl: string) =>
    requestJson<{ comparison: RegressionComparison }>(`/api/maintain/forecasts/${id}/probe`, {
      method: 'POST', body: JSON.stringify({ targetBaseUrl }),
    }),
  previewAdaptation: (id: string) =>
    requestJson<{ preview: AdaptationPreview }>(`/api/maintain/forecasts/${id}/preview`, { method: 'POST' }),
  applyAdaptation: (id: string, previewId: string) =>
    requestJson<{ applied: boolean }>(`/api/maintain/forecasts/${id}/apply`, {
      method: 'POST', body: JSON.stringify({ previewId }),
    }),
  runAdaptation: (id: string) =>
    requestJson<{ comparison: RegressionComparison }>(`/api/maintain/forecasts/${id}/run`, { method: 'POST' }),
  getExpertImpactAdvisory: (id: string, lang?: 'en' | 'vi') =>
    requestJson<{ advisory: QaExpertImpactAdvisory }>(`/api/maintain/forecasts/${id}/expert-advisory`, {
      method: 'POST',
      body: JSON.stringify({ lang }),
    }),

  listBaselines: (specId?: string) =>
    requestJson<{ baselines: BaselineRecord[] }>(
      specId ? `/api/baselines?specId=${encodeURIComponent(specId)}` : '/api/baselines',
    ),

  lockBaseline: (payload: { specId: string; runId: string; name: string; notes?: string }) =>
    requestJson<{ baseline: BaselineRecord }>('/api/baselines', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
