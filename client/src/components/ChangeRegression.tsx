import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  GitCompare,
  Loader2,
  Lock,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { api, specLabel, type CleanSpec, type ForecastDetail } from '../api';
import { dict, type Lang } from '../i18n';
import type {
  BaselineRecord,
  ImpactForecast,
  MaintenanceAnalysisReport,
  QaExpertImpactAdvisory,
  RegressionOutcome,
  TestCase,
} from '../../../shared/types';

type RunningPhase = 'IDLE' | 'LOCKING' | 'PHASE_A' | 'PHASE_B' | 'ADVISORY';

const copy = {
  en: {
    title: 'V1 → V2 Regression & Self-Healing',
    subtitle:
      '① Detect V1 → V2 contract impacts ➔ ② Run live verification & auto-heal suite to V2 ➔ ③ Review Before/After results & Precision / Recall / F1.',
    history: 'Saved sessions',
    newForecast: 'New comparison',
    block1Title: 'Block 1 · Compare V1 Baseline & Updated V2 Spec',
    block2Title: 'Block 2 · Live V2 Verification & Automated Suite Self-Healing',
    block3aTitle: 'Block 3A · Before ➔ After Self-Healing Summary & QA Expert',
    block3bTitle: 'Block 3B · Impact Prediction Accuracy (Precision / Recall / F1)',
    baseline: 'Reference V1 Baseline (Locked in Tab 3)',
    target: 'Updated V2 Specification (Target contract)',
    choose: 'Choose…',
    prerequisites: 'Complete the 2 prerequisites below to run V1 → V2 regression:',
    analyze: 'Compare V1 → V2 Contracts',
    find: 'Search operation, field or test ID',
    operation: 'Operation',
    field: 'Field',
    details: 'Change',
    direct: 'Direct tests',
    setup: 'Setup',
    teardown: 'Teardown',
    noChanges: 'No matching contract changes.',
    affected: 'Impacted tests only',
    all: 'All V1 tests',
    selected: 'selected',
    notes: 'Session notes (optional)',
    lock: 'Lock forecast manually',
    locked: 'Forecast locked',
    download: 'Forecast JSON',
    baselineFile: 'Baseline JSON',
    url: 'V2 Target Server Base URL',
    probe: 'Run Phase A only (Probe V1 on V2)',
    historical:
      'This baseline predates execution-time snapshots. Its saved test definitions may differ from those used in the original run.',
    preview: 'Inspect proposed JSON diff',
    apply: 'Apply proposed V2 suite',
    applied: 'V2 adaptation applied',
    run: 'Run Phase B (Adapted V2 suite)',
    processing: 'Processing…',
    review: 'Review the requests, assertions and setup used by the proposed V2 suite.',
    reference: 'Reference V1',
    proposed: 'Proposed V2',
    ready: 'Ready to run',
    reviewNeeded: 'Review required',
    newTest: 'New test',
    recipe: 'Setup and teardown recipes',
    originalRun: 'Phase A (V1) · Playwright',
    adaptedRun: 'Phase B (V2) · Playwright',
    baselineRun: 'Baseline V1 · Playwright',
    compareFilter: 'Filter evidence rows',
    every: 'All results',
    fp: 'False Positives',
    fn: 'False Negatives',
    unknown: 'Unverified',
    result: 'Assessment',
    evidence: 'Evidence',
    forecast: 'Forecast',
    observed: 'Observed',
    original: 'Phase A (V1)',
    adapted: 'Phase B (V2)',
    impacted: 'Impacted',
    unaffected: 'Passed safely',
    percentNote: 'Scores cover verified baseline tests. Unverified rows are excluded.',
  },
  vi: {
    title: 'Kiểm thử Hồi quy & Tự chữa V1 → V2',
    subtitle:
      '① Khoanh vùng thay đổi hợp đồng V1 → V2 ➔ ② Chạy kiểm chứng thực tế & tự động vá bộ test sang V2 ➔ ③ Xem kết quả Trước/Sau & điểm Precision / Recall / F1.',
    history: 'Phiên đối chiếu đã lưu',
    newForecast: 'Tạo phiên đối chiếu mới',
    block1Title: 'Khối 1 · So sánh Bản gốc V1 & Bản mới V2',
    block2Title: 'Khối 2 · Kiểm chứng thực tế trên V2 & Tự động nâng cấp bộ test',
    block3aTitle: 'Khối 3A · Kết quả Tự chữa (Trước ➔ Sau) & Tư vấn QA Expert',
    block3bTitle: 'Khối 3B · Chấm điểm Thuật toán Dự đoán (Precision / Recall / F1)',
    baseline: 'Bản gốc V1 (Mốc kết quả đã khóa ở Tab 3)',
    target: 'Bản mới V2 (Spec / SRS sau khi thay đổi)',
    choose: 'Chọn…',
    prerequisites: 'Cần đủ 2 điều kiện dưới đây để chạy đối chiếu hồi quy V1 → V2:',
    analyze: 'So Sánh Hợp Đồng V1 → V2',
    find: 'Tìm endpoint, trường hoặc mã bài test',
    operation: 'Endpoint',
    field: 'Trường',
    details: 'Thay đổi',
    direct: 'Test trực tiếp',
    setup: 'Chuẩn bị',
    teardown: 'Dọn dẹp',
    noChanges: 'Không có thay đổi phù hợp.',
    affected: 'Chỉ chọn ca bị ảnh hưởng',
    all: 'Chọn toàn bộ test V1',
    selected: 'đã chọn',
    notes: 'Ghi chú phiên đối chiếu (tùy chọn)',
    lock: 'Chốt danh sách dự đoán thủ công',
    locked: 'Đã chốt dự đoán',
    download: 'Tải dự đoán JSON',
    baselineFile: 'Mốc V1 JSON',
    url: 'URL máy chủ API V2 đích',
    probe: 'Chạy riêng Pha A (Thử V1 lên V2)',
    historical:
      'Mốc cũ được tạo trước khi hệ thống lưu dữ liệu đầu vào tại thời điểm chạy. Nội dung test đã lưu có thể khác lượt chạy gốc.',
    preview: 'Xem chi tiết JSON đề xuất',
    apply: 'Áp dụng đề xuất V2',
    applied: 'Đã áp dụng cập nhật V2',
    run: 'Chạy riêng Pha B (Bộ test V2)',
    processing: 'Đang xử lý…',
    review: 'Kiểm tra request, điều kiện kiểm thử và các bước chuẩn bị trước khi áp dụng.',
    reference: 'Bản gốc V1',
    proposed: 'Đề xuất V2',
    ready: 'Sẵn sàng chạy',
    reviewNeeded: 'Cần xem lại',
    newTest: 'Test mới',
    recipe: 'Recipe chuẩn bị và dọn dẹp',
    originalRun: 'Pha A (V1) · Playwright',
    adaptedRun: 'Pha B (V2) · Playwright',
    baselineRun: 'Mốc V1 · Playwright',
    compareFilter: 'Lọc bằng chứng theo nhóm',
    every: 'Tất cả kết quả',
    fp: 'Cảnh báo dư',
    fn: 'Bỏ sót',
    unknown: 'Chưa xác minh',
    result: 'Nhận định',
    evidence: 'Bằng chứng',
    forecast: 'Dự đoán',
    observed: 'Thực tế',
    original: 'Pha A (V1)',
    adapted: 'Pha B (V2)',
    impacted: 'Có ảnh hưởng',
    unaffected: 'Không bị vỡ',
    percentNote: 'Chỉ tính điểm trên các test tham chiếu đã xác minh.',
  },
} as const;

const outcomes: Record<RegressionOutcome, [string, string]> = {
  UNCHANGED_PASS: ['Stable', 'Ổn định'],
  HEALED_PASS: ['Passes after adaptation', 'Đạt sau tự chữa'],
  INTENTIONAL_BREAKING: ['Contract incompatibility', 'Sai lệch do đổi hợp đồng'],
  TRUE_REGRESSION: ['Regression', 'Lỗi hồi quy'],
  NEW_ENDPOINT_PASS: ['New endpoint passes', 'Endpoint mới đạt'],
  NEW_ENDPOINT_FAIL: ['New endpoint fails', 'Endpoint mới thất bại'],
  DEPRECATED: ['Endpoint retired', 'Endpoint đã bỏ'],
  UNVERIFIED: ['Unverified', 'Chưa xác minh'],
};

const card = 'rounded-lg border border-slate-200 bg-white p-5 space-y-4';
const control = 'mt-1 block w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';
const button =
  'inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer';
const primary =
  'inline-flex items-center gap-2 rounded-md bg-blue-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer';
const link = 'font-medium text-blue-700 hover:underline';
const cell = 'p-2.5 align-top';

function reviewFields(test: TestCase | undefined) {
  if (!test) return null;
  return {
    request: test.request,
    assertions: test.assertions.map(({ id, ...assertion }) => assertion),
    setup: test.setupSteps,
    teardown: test.teardownSteps,
  };
}

interface Props {
  lang: Lang;
  specs: CleanSpec[];
  activeSpec?: CleanSpec | null;
  baselines: BaselineRecord[];
  onNavigateTab?: (tab: 'EXPLORER' | 'STUDIO' | 'DASHBOARD' | 'REGRESSION') => void;
  onOpenSpecInStudio?: (specId: string) => void;
  onSpecImported?: (spec: CleanSpec) => void;
  onTestChanges: () => Promise<void>;
}

export function ChangeRegression({
  lang,
  specs,
  activeSpec,
  baselines,
  onNavigateTab,
  onOpenSpecInStudio,
  onSpecImported,
  onTestChanges,
}: Props) {
  const t = copy[lang];
  const g = dict[lang];
  const [baselineId, setBaselineId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [analysis, setAnalysis] = useState<MaintenanceAnalysisReport>();
  const [selected, setSelected] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [forecasts, setForecasts] = useState<ImpactForecast[]>([]);
  const [detail, setDetail] = useState<ForecastDetail>();
  const [advisory, setAdvisory] = useState<QaExpertImpactAdvisory | null>(null);
  const [v2CloneBanner, setV2CloneBanner] = useState<string[] | null>(null);
  const [targetUrl, setTargetUrl] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [runningPhase, setRunningPhase] = useState<RunningPhase>('IDLE');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .listForecasts()
      .then(({ forecasts: items }) => {
        if (!cancelled) setForecasts(items);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!baselineId && baselines.length === 1) setBaselineId(baselines[0].id);
  }, [baselineId, baselines]);

  useEffect(() => {
    setAdvisory(null);
  }, [lang]);

  const withAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const clearAnalysis = () => {
    setAnalysis(undefined);
    setSelected([]);
    setQuery('');
    setError('');
    setEvidenceOpen(false);
  };

  const draftBaseline = baselines.find((item) => item.id === baselineId);
  const forecast = detail?.forecast;
  const baseline = forecast ? baselines.find((item) => item.id === forecast.baselineId) : draftBaseline;
  const report = forecast?.analysis ?? analysis;
  const comparison = detail?.comparison;
  const preview = detail?.preview;
  const endpoint = forecast ? '/api/maintain/forecasts/' + forecast.id : '';
  const selectedIds = new Set(forecast?.selectedTestIds ?? selected);
  const match = query.trim().toLowerCase();
  const changes =
    report?.changeImpacts.filter((change) =>
      [change.operationId, change.field, change.summary, ...change.direct, ...change.setup, ...change.teardown].some(
        (part) => part.toLowerCase().includes(match),
      ),
    ) ?? [];
  const baselineName = (item: BaselineRecord) =>
    /^QG2 Official V1 Baseline$/i.test(item.name)
      ? lang === 'vi'
        ? 'Mốc kết quả V1'
        : 'Baseline snapshot'
      : item.name;

  const openForecast = (id: string) =>
    withAction(async () => {
      if (!id) {
        setDetail(undefined);
        setAdvisory(null);
        setEvidenceOpen(false);
        return;
      }
      const data = await api.getForecast(id);
      setDetail(data);
      setAdvisory(null);
      setTargetUrl(data.comparison?.targetBaseUrl ?? data.forecast.targetBaseUrl);
      setFilter('ALL');
      setEvidenceOpen(false);
      setQuery('');
    });

  const selectAffected = (value: MaintenanceAnalysisReport) =>
    setSelected(value.impacts.filter((item) => item.classification !== 'UNAFFECTED').map((item) => item.testCaseId));

  const pct = (value: number | null) => (value === null ? '—' : (value * 100).toFixed(1) + '%');
  const score = comparison?.accuracy;
  const compareRows =
    comparison?.rows.filter((row) => {
      if (filter === 'TP') return row.forecastImpact && row.observedImpact === true;
      if (filter === 'FP') return row.forecastImpact && row.observedImpact === false;
      if (filter === 'FN') return !row.forecastImpact && row.observedImpact === true;
      if (filter === 'TN') return !row.forecastImpact && row.observedImpact === false;
      if (filter === 'UNKNOWN') return row.observedImpact === null && !row.outcome.startsWith('NEW_ENDPOINT');
      return true;
    }) ?? [];

  const candidateV2Specs = specs.filter((spec) => spec.id !== draftBaseline?.specId);
  const cloneSourceSpecId = draftBaseline?.specId || activeSpec?.id || specs[0]?.id;

  // Outcome counts for Before -> After visual summary and Phase B status card
  const brokenOnV1ProbeCount = score ? score.truePositives + score.falseNegatives : 0;
  const passedOnV1ProbeCount = score ? score.falsePositives + score.trueNegatives : 0;
  const healedPassCount = comparison ? comparison.rows.filter((r) => r.outcome === 'HEALED_PASS').length : 0;
  const newEndpointPassCount = comparison ? comparison.rows.filter((r) => r.outcome === 'NEW_ENDPOINT_PASS').length : 0;
  const newEndpointTotalCount = comparison
    ? comparison.rows.filter((r) => r.outcome.startsWith('NEW_ENDPOINT')).length
    : 0;
  const unchangedPassCount = comparison ? comparison.rows.filter((r) => r.outcome === 'UNCHANGED_PASS').length : 0;
  const deprecatedCount = comparison ? comparison.rows.filter((r) => r.outcome === 'DEPRECATED').length : 0;
  const remainingFailCount = comparison
    ? comparison.rows.filter(
        (r) =>
          r.outcome === 'INTENTIONAL_BREAKING' ||
          r.outcome === 'TRUE_REGRESSION' ||
          r.outcome === 'NEW_ENDPOINT_FAIL',
      ).length
    : 0;

  const handleQuickCloneV2 = () => {
    if (!cloneSourceSpecId) return;
    void withAction(async () => {
      const res = await api.cloneV2SandboxSpec(cloneSourceSpecId);
      onSpecImported?.(res.spec);
      setTargetId(res.spec.id);
      setTargetUrl(res.spec.baseUrl);
      setV2CloneBanner(res.changesSummary);
      clearAnalysis();
    });
  };

  const handleRunFullPipeline = () => {
    if (!report && !forecast) return;
    const urlToUse =
      targetUrl.trim() || forecast?.targetBaseUrl || specs.find((s) => s.id === targetId)?.baseUrl || '';
    if (!urlToUse) return;
    void withAction(async () => {
      try {
        let activeForecast = forecast;
        let activeComparison = comparison;
        let activePreview = preview;
        let isApplied = Boolean(detail?.applied);

        // 1. Auto-lock forecast if not yet locked (fall back to all baseline tests when 0 impacted + only new V2 APIs)
        if (!activeForecast) {
          setRunningPhase('LOCKING');
          const idsToLock =
            selected.length > 0 ? selected : (report?.impacts.map((item) => item.testCaseId) ?? []);
          const lockedRes = await api.lockForecast(baselineId, targetId, idsToLock, notes);
          activeForecast = lockedRes.forecast;
          setForecasts((items) => [activeForecast!, ...items.filter((i) => i.id !== activeForecast!.id)]);
          setDetail({ forecast: activeForecast, applied: false });
        }

        // 2. Phase A: Probe unmodified V1 suite against V2 Server
        if (!activeComparison) {
          setRunningPhase('PHASE_A');
          const probeRes = await api.probeForecast(activeForecast.id, urlToUse);
          activeComparison = probeRes.comparison;
          setDetail({
            forecast: activeForecast,
            comparison: activeComparison,
            preview: activePreview,
            applied: isApplied,
          });
        }

        // 3. Phase B: Preview -> Apply -> Run Self-Healed V2 Suite
        if (!activeComparison.adaptedRunId) {
          setRunningPhase('PHASE_B');
          if (!activePreview) {
            const prevRes = await api.previewAdaptation(activeForecast.id);
            activePreview = prevRes.preview;
          }
          if (!isApplied) {
            await api.applyAdaptation(activeForecast.id, activePreview.id);
            isApplied = true;
          }
          const runRes = await api.runAdaptation(activeForecast.id);
          activeComparison = runRes.comparison;
          setDetail({
            forecast: activeForecast,
            preview: activePreview,
            applied: isApplied,
            comparison: activeComparison,
          });
          await onTestChanges();
        }

        // 4. Auto-fetch QA Expert advisory (non-fatal if AI pool is unavailable)
        setRunningPhase('ADVISORY');
        try {
          const advRes = await api.getExpertImpactAdvisory(activeForecast.id, lang);
          setAdvisory(advRes.advisory);
        } catch {
          // User can still refresh QA Expert manually from Block 3A
        }
      } finally {
        setRunningPhase('IDLE');
      }
    });
  };

  const runningLabel = () => {
    if (runningPhase === 'LOCKING') {
      return lang === 'vi' ? 'Đang chốt danh sách dự đoán…' : 'Locking impact forecast…';
    }
    if (runningPhase === 'PHASE_A') {
      return lang === 'vi' ? 'Pha A: Đang chạy bộ test V1 lên Server V2…' : 'Phase A: Probing V1 suite on V2…';
    }
    if (runningPhase === 'PHASE_B') {
      return lang === 'vi' ? 'Pha B: Đang tự vá bộ test sang V2 & chạy lại…' : 'Phase B: Self-healing & running V2 suite…';
    }
    if (runningPhase === 'ADVISORY') {
      return lang === 'vi' ? 'Đang tổng hợp nhận định QA Expert…' : 'Generating QA Expert insights…';
    }
    return t.processing;
  };

  const phaseAActive = runningPhase === 'LOCKING' || runningPhase === 'PHASE_A';
  const phaseBActive = runningPhase === 'PHASE_B';
  const phaseADone = Boolean(comparison && score);
  const phaseBDone = Boolean(comparison?.adaptedRunId);
  const cm = comparison?.changeMetrics;

  return (
    <div className="space-y-4" aria-busy={busy}>
      {/* Compact Top Header Bar + Saved Sessions + Reset */}
      <section className="rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <GitCompare className="h-4 w-4 text-blue-600 shrink-0" />
              {t.title}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{t.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {forecasts.length > 0 && (
              <select
                aria-label={t.history}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 max-w-xs"
                disabled={busy}
                value={forecast?.id ?? ''}
                onChange={(event) => void openForecast(event.target.value)}
              >
                <option value="">
                  {t.history} ({forecasts.length})
                </option>
                {forecasts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.targetTitle} · {new Date(item.lockedAt).toLocaleString(lang)}
                  </option>
                ))}
              </select>
            )}
            {(forecast || report) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDetail(undefined);
                  setAdvisory(null);
                  setRunningPhase('IDLE');
                  clearAnalysis();
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t.newForecast}
              </button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          {error}
        </p>
      )}

      {v2CloneBanner && v2CloneBanner.length > 0 && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1">
          <div className="font-semibold">
            {lang === 'vi'
              ? 'Đã tạo nhanh Bản V2 Mẫu chạy sẵn trên Contract Sandbox với các thay đổi sau:'
              : 'Created instant V2 Sandbox evolution spec with these contract changes:'}
          </div>
          <ul className="list-disc list-inside space-y-0.5 font-mono text-[11px]">
            {v2CloneBanner.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {/* =====================================================================
          KHỐI 1 — SO SÁNH BẢN GỐC V1 & BẢN MỚI V2 ("Dev / BA vừa sửa gì?")
         ===================================================================== */}
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
              1
            </span>
            {t.block1Title}
          </h3>
          {report && (
            <span className="text-xs font-medium text-slate-500">
              {lang === 'vi'
                ? `${report.changeImpacts.length} thay đổi hợp đồng · ${selectedIds.size}/${report.summary.totalBaseTests} bài test V1 được chọn`
                : `${report.changeImpacts.length} contract changes · ${selectedIds.size}/${report.summary.totalBaseTests} V1 tests selected`}
            </span>
          )}
        </div>

        {forecast ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2 font-medium text-slate-800">
              <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                V1: <strong>{baseline ? baselineName(baseline) : forecast.baseTitle}</strong>
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900">
                V2: <strong>{forecast.targetTitle}</strong>
              </span>
              <span className="text-slate-500 inline-flex items-center gap-1">
                <Lock className="h-3 w-3" />
                {t.locked} · {new Date(forecast.lockedAt).toLocaleString(lang)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {baseline && (
                <a className={link} href={'/api/baselines/' + baseline.id + '/export'}>
                  {t.baselineFile}
                </a>
              )}
              <a className={link} href={endpoint + '/export'}>
                {t.download}
              </a>
            </div>
          </div>
        ) : (
          <>
            {/* Readiness Checklist when V1 baseline or V2 spec is missing */}
            {(baselines.length === 0 || candidateV2Specs.length === 0) && (
              <div className="rounded-md border border-blue-200 bg-blue-50/60 p-3.5 space-y-2 text-xs text-slate-800">
                <div className="font-semibold text-blue-950">{t.prerequisites}</div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={baselines.length > 0 ? 'text-emerald-600 font-bold' : 'text-amber-600 font-bold'}
                      >
                        {baselines.length > 0 ? '✓' : '①'}
                      </span>
                      {lang === 'vi'
                        ? baselines.length > 0
                          ? `Đã có ${baselines.length} mốc kết quả V1 (Baseline).`
                          : 'Chưa lưu Mốc kết quả V1 (Baseline) — cần chạy bộ test V1 ở Tab 3 rồi bấm "Lưu mốc kết quả".'
                        : baselines.length > 0
                          ? `${baselines.length} V1 baseline snapshot(s) ready.`
                          : 'No V1 Baseline saved yet — run V1 tests in Tab 3 and click "Lock Baseline".'}
                    </span>
                    {baselines.length === 0 && onNavigateTab && (
                      <button
                        type="button"
                        onClick={() => onNavigateTab('DASHBOARD')}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-blue-300 text-blue-800 hover:bg-blue-100 rounded inline-flex items-center gap-1 cursor-pointer"
                      >
                        {lang === 'vi' ? 'Sang Tab 3 Lưu Mốc V1' : 'Go to Tab 3 to Lock V1'}
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={
                          candidateV2Specs.length > 0 ? 'text-emerald-600 font-bold' : 'text-amber-600 font-bold'
                        }
                      >
                        {candidateV2Specs.length > 0 ? '✓' : '②'}
                      </span>
                      {lang === 'vi'
                        ? candidateV2Specs.length > 0
                          ? `Đã có ${candidateV2Specs.length} bản đặc tả để chọn làm V2.`
                          : 'Chưa có Bản mới V2 để so sánh — nhập thêm Spec/SRS V2 ở Tab 1 hoặc bấm tạo nhanh Bản V2 Mẫu.'
                        : candidateV2Specs.length > 0
                          ? `${candidateV2Specs.length} candidate V2 spec(s) available.`
                          : 'No V2 target spec yet — import V2 in Tab 1 or create an instant V2 Sandbox clone.'}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {onNavigateTab && (
                        <button
                          type="button"
                          onClick={() => onNavigateTab('EXPLORER')}
                          className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded inline-flex items-center gap-1 cursor-pointer"
                        >
                          {lang === 'vi' ? 'Sang Tab 1 nhập V2' : 'Import V2 in Tab 1'}
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                      {cloneSourceSpecId && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleQuickCloneV2}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="h-3 w-3" />
                          {lang === 'vi' ? 'Tạo nhanh Bản V2 Mẫu (Sandbox)' : 'Create Instant V2 Sandbox'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Horizontal Selector Row: [ V1 Baseline ] ---> [ V2 Spec ] */}
            <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] items-end">
              <label className="block min-w-0 text-xs font-semibold text-slate-700">
                {t.baseline}
                <select
                  className={control}
                  disabled={busy}
                  value={baselineId}
                  onChange={(event) => {
                    const nextBaseId = event.target.value;
                    setBaselineId(nextBaseId);
                    if (baselines.find((item) => item.id === nextBaseId)?.specId === targetId) {
                      setTargetId('');
                      setTargetUrl('');
                    }
                    clearAnalysis();
                  }}
                >
                  <option value="">{t.choose}</option>
                  {baselines.map((item) => (
                    <option key={item.id} value={item.id}>
                      {baselineName(item)} · {new Date(item.lockedAt).toLocaleString(lang)}
                    </option>
                  ))}
                </select>
              </label>

              <div className="hidden md:flex items-center justify-center pb-2.5 text-slate-400">
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                  V1 <ArrowRight className="h-3.5 w-3.5 text-blue-600" /> V2
                </span>
              </div>

              <label className="block min-w-0 text-xs font-semibold text-slate-700">
                {t.target}
                <select
                  className={control}
                  disabled={busy}
                  value={targetId}
                  onChange={(event) => {
                    const nextTargetId = event.target.value;
                    setTargetId(nextTargetId);
                    const chosen = specs.find((s) => s.id === nextTargetId);
                    setTargetUrl(chosen?.baseUrl ?? '');
                    clearAnalysis();
                  }}
                >
                  <option value="">{t.choose}</option>
                  {candidateV2Specs.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {specLabel(spec)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={primary}
                disabled={busy || !baselineId || !targetId}
                onClick={() =>
                  void withAction(async () => {
                    const result = await api.analyzeForecast(baselineId, targetId);
                    setAnalysis(result);
                    selectAffected(result);
                    const chosen = specs.find((s) => s.id === targetId);
                    if (chosen?.baseUrl && !targetUrl) {
                      setTargetUrl(chosen.baseUrl);
                    }
                  })
                }
              >
                <Search className="h-4 w-4" />
                {t.analyze}
              </button>

              {cloneSourceSpecId && baselines.length > 0 && candidateV2Specs.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleQuickCloneV2}
                  className="px-3 py-2 text-xs font-medium rounded-md border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {lang === 'vi' ? 'Tạo thêm Bản V2 Mẫu (Sandbox)' : 'Create Demo V2 Sandbox'}
                </button>
              )}
            </div>
          </>
        )}

        {/* 4 Bold Color-Coded 3-Zone Impact Summary Cards */}
        {report && (
          <div className="space-y-3 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-md border border-rose-200 bg-rose-50/70 p-3">
                <div className="text-xs font-semibold text-rose-900">
                  {lang === 'vi' ? 'Ảnh hưởng trực tiếp' : 'Direct Impact'}
                </div>
                <div className="text-2xl font-bold tabular-nums text-rose-950 mt-0.5">
                  {report.summary.directImpact}
                  <span className="ml-1 text-xs font-normal text-rose-800">
                    {lang === 'vi' ? 'bài test' : 'tests'}
                  </span>
                </div>
                <div className="text-[11px] text-rose-800 mt-1">
                  {lang === 'vi'
                    ? 'API bị sửa trường, kiểu dữ liệu hoặc mã HTTP'
                    : 'Endpoint fields, schema types, or statuses changed'}
                  {report.summary.deprecated > 0 &&
                    (lang === 'vi'
                      ? ` (+${report.summary.deprecated} bài thuộc API đã xóa)`
                      : ` (+${report.summary.deprecated} deprecated)`)}
                </div>
              </div>

              <div className="rounded-md border border-amber-200 bg-amber-50/70 p-3">
                <div className="text-xs font-semibold text-amber-900">
                  {lang === 'vi' ? 'Ảnh hưởng dây chuyền (Setup)' : 'Transitive Setup Impact'}
                </div>
                <div className="text-2xl font-bold tabular-nums text-amber-950 mt-0.5">
                  {report.summary.transitiveSetupImpact}
                  <span className="ml-1 text-xs font-normal text-amber-800">
                    {lang === 'vi' ? 'bài test' : 'tests'}
                  </span>
                </div>
                <div className="text-[11px] text-amber-800 mt-1">
                  {lang === 'vi'
                    ? 'API chính không đổi nhưng bước tạo dữ liệu phía trước bị sửa'
                    : 'Target API unchanged, but upstream setup step changed'}
                </div>
              </div>

              <div className="rounded-md border border-emerald-200 bg-emerald-50/70 p-3">
                <div className="text-xs font-semibold text-emerald-900">
                  {lang === 'vi' ? 'An toàn giữ nguyên' : 'Safe / Unaffected'}
                </div>
                <div className="text-2xl font-bold tabular-nums text-emerald-950 mt-0.5">
                  {report.summary.unaffected}
                  <span className="ml-1 text-xs font-normal text-emerald-800">
                    {lang === 'vi' ? 'bài test' : 'tests'}
                  </span>
                </div>
                <div className="text-[11px] text-emerald-800 mt-1">
                  {lang === 'vi'
                    ? 'API không đổi — giữ nguyên không cần sửa lại'
                    : 'Unchanged contract — safe to keep untouched'}
                </div>
              </div>

              <div className="rounded-md border border-sky-200 bg-sky-50/70 p-3">
                <div className="text-xs font-semibold text-sky-900">
                  {lang === 'vi' ? 'API mới ở V2' : 'New V2 Endpoints'}
                </div>
                <div className="text-2xl font-bold tabular-nums text-sky-950 mt-0.5">
                  {report.diff.addedOperations.length}
                  <span className="ml-1 text-xs font-normal text-sky-800">API</span>
                </div>
                <div className="text-[11px] text-sky-800 mt-1">
                  {lang === 'vi'
                    ? 'Chưa có ở V1 — hệ thống sẽ tự động sinh bộ test mới'
                    : 'New in V2 — tests will be auto-generated in Phase B'}
                </div>
              </div>
            </div>

            {/* Collapsible Field-Diff Table & Manual Test Selection */}
            <details className="rounded-md border border-slate-200 bg-slate-50/60 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-700 select-none">
                {lang === 'vi'
                  ? `Xem bảng chi tiết trường thay đổi (${report.changeImpacts.length}) & tùy chỉnh danh sách test (${selectedIds.size}/${report.summary.totalBaseTests} đã chọn)`
                  : `Inspect field-level contract changes (${report.changeImpacts.length}) & customize selected tests (${selectedIds.size}/${report.summary.totalBaseTests} selected)`}
              </summary>

              <div className="mt-3 space-y-4">
                <div className="space-y-2">
                  <input
                    type="search"
                    className={control}
                    aria-label={t.find}
                    placeholder={t.find}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  {changes.length === 0 ? (
                    <p className="text-xs text-slate-600">{t.noChanges}</p>
                  ) : (
                    <div className="max-h-72 overflow-auto rounded-md border border-slate-200 bg-white">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 bg-slate-100">
                          <tr>
                            {[t.operation, t.field, t.details, t.direct, t.setup, t.teardown].map((label) => (
                              <th key={label} className={cell}>
                                {label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {changes.map((change, index) => (
                            <tr key={index} className="border-t border-slate-100">
                              <th scope="row" className={cell + ' font-mono'}>
                                {change.operationId}
                              </th>
                              <td className={cell + ' font-mono'}>{change.field}</td>
                              <td className={cell}>{change.summary}</td>
                              {[change.direct, change.setup, change.teardown].map((ids, col) => (
                                <td key={col} className={cell}>
                                  {ids.length > 0 ? (
                                    <details>
                                      <summary className="cursor-pointer">{ids.length}</summary>
                                      <ul className="mt-1 space-y-0.5 font-mono">
                                        {ids.map((id) => (
                                          <li key={id}>{id}</li>
                                        ))}
                                      </ul>
                                    </details>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="space-y-2 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">
                      {lang === 'vi'
                        ? `Danh sách bài test dự đoán bị ảnh hưởng (${selectedIds.size}/${report.summary.totalBaseTests} ${t.selected})`
                        : `Predicted impacted baseline tests (${selectedIds.size}/${report.summary.totalBaseTests} ${t.selected})`}
                    </span>
                    {!forecast && (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={button} disabled={busy} onClick={() => selectAffected(report)}>
                          {t.affected}
                        </button>
                        <button
                          type="button"
                          className={button}
                          disabled={busy}
                          onClick={() => setSelected(report.impacts.map((item) => item.testCaseId))}
                        >
                          {t.all}
                        </button>
                      </div>
                    )}
                  </div>

                  <fieldset
                    disabled={busy || Boolean(forecast)}
                    aria-label={lang === 'vi' ? 'Danh sách bài test dự đoán' : 'Predicted impacted tests'}
                    className="max-h-56 space-y-1.5 overflow-auto rounded-md border border-slate-200 bg-white p-3"
                  >
                    {report.impacts.map((item) => (
                      <label key={item.testCaseId} className="flex items-start gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(item.testCaseId)}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((ids) =>
                              checked ? [...ids, item.testCaseId] : ids.filter((id) => id !== item.testCaseId),
                            );
                          }}
                        />
                        <span>
                          <span className="font-mono text-slate-700">{item.stableId}</span> · {item.title}
                          {item.reasons.length > 0 && (
                            <span className="block text-slate-500">{item.reasons.join(' · ')}</span>
                          )}
                        </span>
                      </label>
                    ))}
                  </fieldset>

                  {forecast ? (
                    forecast.notes && <p className="text-xs text-slate-600">{forecast.notes}</p>
                  ) : (
                    <label className="block text-xs font-medium text-slate-700">
                      {t.notes}
                      <textarea
                        className={control + ' text-xs'}
                        rows={2}
                        maxLength={2000}
                        disabled={busy}
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                      />
                    </label>
                  )}
                </div>
              </div>
            </details>
          </div>
        )}
      </section>

      {/* =====================================================================
          KHỐI 2 — KIỂM CHỨNG THỰC TẾ & TỰ CHỮA (1 NÚT BẤM — SÁNG ĐÈN 2 PHA)
         ===================================================================== */}
      {(report || forecast) && (
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-bold text-white">
                2
              </span>
              {t.block2Title}
            </h3>
            {phaseBDone && (
              <span className="px-2.5 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {lang === 'vi' ? 'Đã hoàn tất kiểm chứng & tự chữa V2' : 'Verified & Self-Healed to V2'}
              </span>
            )}
          </div>

          {forecast && !forecast.baselineInputsRecorded && (
            <p className="rounded-md bg-amber-50 border border-amber-200 p-3 text-xs text-amber-950">{t.historical}</p>
          )}

          {/* Target Server URL + Single Primary Green Execution Button */}
          <div className="grid gap-3 md:grid-cols-[1fr_auto] items-end rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
            <label className="block min-w-0 text-xs font-semibold text-slate-700">
              <span className="flex items-center gap-2">
                <span>{t.url}</span>
                {targetUrl.includes('/api/sandbox/') && (
                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                    {lang === 'vi' ? 'Sandbox tự động V2' : 'Auto V2 Sandbox'}
                  </span>
                )}
              </span>
              <input
                type="url"
                className={control + ' font-mono text-xs'}
                value={targetUrl}
                required
                disabled={busy || Boolean(comparison)}
                placeholder="http://127.0.0.1:3001/api/sandbox/..."
                onChange={(event) => setTargetUrl(event.target.value)}
              />
            </label>

            {!phaseBDone ? (
              <button
                type="button"
                disabled={busy || !targetUrl.trim()}
                onClick={handleRunFullPipeline}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white shadow-sm cursor-pointer whitespace-nowrap"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {busy
                  ? runningLabel()
                  : phaseADone
                    ? lang === 'vi'
                      ? 'Tiếp tục Pha B: Tự chữa sang V2 & Chạy lại'
                      : 'Continue Phase B: Self-Heal to V2 & Run'
                    : lang === 'vi'
                      ? 'Chạy Kiểm Chứng Thực Tế & Tự Động Nâng Cấp Lên V2'
                      : 'Run Live Verification & Auto-Upgrade to V2'}
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4" />
                {lang === 'vi' ? 'Hoàn tất 2 Pha' : 'Both Phases Complete'}
              </div>
            )}
          </div>

          {/* Live 2-Phase Mechanism Indicator: [ Pha A ] ---> [ Pha B ] */}
          <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] items-stretch">
            {/* Phase A Card */}
            <div
              className={`rounded-md border p-3.5 space-y-2 transition-colors ${
                phaseAActive
                  ? 'border-blue-500 bg-blue-50/80 ring-2 ring-blue-500/30'
                  : phaseADone
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  {lang === 'vi' ? 'Pha A · Chạy thử bộ test V1 cũ lên Server V2' : 'Phase A · Probe Original V1 Suite on V2'}
                </span>
                {phaseAActive ? (
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-blue-100 text-blue-800 inline-flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {lang === 'vi' ? 'Đang chạy…' : 'Running…'}
                  </span>
                ) : phaseADone ? (
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                    ✓ {lang === 'vi' ? 'Đã đo thực tế' : 'Observed'}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-slate-100 text-slate-600">
                    {lang === 'vi' ? 'Chờ chạy' : 'Pending'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-600">
                {lang === 'vi'
                  ? 'Chạy nguyên bộ test V1 chưa sửa lên V2 bằng Playwright để đo thực tế bài nào vỡ thật — lấy căn cứ chấm điểm TP / FP / FN.'
                  : 'Runs unmodified V1 tests on V2 via Playwright to record ground-truth breakages for TP / FP / FN scoring.'}
              </p>
              {phaseADone && score && (
                <div className="rounded border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-800">
                  {lang === 'vi'
                    ? `Thực tế: ${brokenOnV1ProbeCount} bài vỡ thật (Bắt đúng TP = ${score.truePositives}, Bỏ sót FN = ${score.falseNegatives}) · ${passedOnV1ProbeCount} bài vẫn PASS`
                    : `Observed: ${brokenOnV1ProbeCount} broken (Caught TP = ${score.truePositives}, Missed FN = ${score.falseNegatives}) · ${passedOnV1ProbeCount} passed`}
                </div>
              )}
            </div>

            <div className="hidden md:flex items-center justify-center text-slate-400">
              <ArrowRight className="h-5 w-5" />
            </div>

            {/* Phase B Card */}
            <div
              className={`rounded-md border p-3.5 space-y-2 transition-colors ${
                phaseBActive
                  ? 'border-indigo-500 bg-indigo-50/80 ring-2 ring-indigo-500/30'
                  : phaseBDone
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  {lang === 'vi' ? 'Pha B · Tự chữa (Self-Heal) sang V2 & Chạy lại' : 'Phase B · Self-Heal Suite to V2 & Re-Run'}
                </span>
                {phaseBActive ? (
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-indigo-100 text-indigo-800 inline-flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {lang === 'vi' ? 'Đang tự vá & chạy…' : 'Healing & running…'}
                  </span>
                ) : phaseBDone ? (
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                    ✓ {lang === 'vi' ? 'Đã nâng cấp V2' : 'V2 Ready'}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-slate-100 text-slate-600">
                    {lang === 'vi' ? 'Tự chạy sau Pha A' : 'Auto after Phase A'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-600">
                {lang === 'vi'
                  ? 'Tự động vá payload / schema theo hợp đồng V2, sinh thêm bài test cho API mới ở V2 và chạy lại toàn bộ bằng Playwright.'
                  : 'Auto-updates impacted payloads/schemas for V2, generates tests for new endpoints, and re-runs the full V2 suite.'}
              </p>
              {phaseBDone && (
                <div className="rounded border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-800">
                  {lang === 'vi'
                    ? `Kết quả V2: Tự vá ĐẠT ${healedPassCount} bài lỗi + Sinh mới ĐẠT ${newEndpointPassCount}/${newEndpointTotalCount} bài API V2 (+${unchangedPassCount} bài ổn định ĐẠT)`
                    : `V2 Result: Healed ${healedPassCount} broken + ${newEndpointPassCount}/${newEndpointTotalCount} new V2 API tests PASS (+${unchangedPassCount} unchanged PASS)`}
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Advanced Controls: Inspect JSON Diff / Run Individual Steps */}
          <details className="rounded-md border border-slate-200 bg-slate-50/50 p-3">
            <summary className="cursor-pointer text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 select-none">
              <Wrench className="h-3.5 w-3.5" />
              {lang === 'vi'
                ? 'Tùy chọn nâng cao: Xem chi tiết JSON đề xuất trước khi áp dụng / Chạy từng pha thủ công'
                : 'Advanced options: Inspect proposed JSON diff / Run individual phases manually'}
            </summary>

            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {!forecast && report && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy || (selected.length === 0 && report.impacts.length === 0)}
                    onClick={() =>
                      void withAction(async () => {
                        const idsToLock =
                          selected.length > 0 ? selected : report.impacts.map((item) => item.testCaseId);
                        const { forecast: saved } = await api.lockForecast(baselineId, targetId, idsToLock, notes);
                        setForecasts((items) => [saved, ...items.filter((i) => i.id !== saved.id)]);
                        setDetail({ forecast: saved, applied: false });
                        setTargetUrl((prev) => prev || saved.targetBaseUrl);
                      })
                    }
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {t.lock}
                  </button>
                )}

                {forecast && !comparison && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy || !targetUrl.trim()}
                    onClick={() =>
                      void withAction(async () => {
                        const result = await api.probeForecast(forecast.id, targetUrl.trim());
                        setDetail({ forecast, comparison: result.comparison, applied: false });
                      })
                    }
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t.probe}
                  </button>
                )}

                {forecast && comparison && !detail?.applied && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() =>
                      void withAction(async () => {
                        const result = await api.previewAdaptation(forecast.id);
                        setDetail({ ...detail!, preview: result.preview });
                      })
                    }
                  >
                    {t.preview}
                  </button>
                )}
              </div>

              {preview && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600">{t.review}</p>
                  <div className="max-h-72 space-y-2 overflow-auto rounded-md border border-slate-200 bg-white p-3 text-xs">
                    {preview.plan.testCases.map((test) => {
                      const original = baseline?.snapshot.testCases.find((item) => item.stableId === test.stableId);
                      const content = (item: TestCase | undefined) => JSON.stringify(reviewFields(item), null, 2) ?? '';
                      return (
                        <details key={test.id} className="rounded border border-slate-200 p-2">
                          <summary className="cursor-pointer">
                            <span className="font-mono">{test.stableId}</span> ·{' '}
                            {test.validation?.valid && test.enabled ? t.ready : t.reviewNeeded}
                            {!original && ' · ' + t.newTest}
                          </summary>
                          <div className="mt-2 grid gap-2 md:grid-cols-2">
                            <div>
                              <strong>{t.reference}</strong>
                              <pre className="mt-1 max-h-60 overflow-auto bg-slate-50 p-2">
                                {original ? content(original) : '—'}
                              </pre>
                            </div>
                            <div>
                              <strong>{t.proposed}</strong>
                              <pre className="mt-1 max-h-60 overflow-auto bg-slate-50 p-2">{content(test)}</pre>
                            </div>
                          </div>
                          {test.validation?.issues.length ? (
                            <ul className="mt-2 list-inside list-disc text-rose-700">
                              {test.validation.issues.map((issue, index) => (
                                <li key={index}>{issue.message}</li>
                              ))}
                            </ul>
                          ) : null}
                        </details>
                      );
                    })}
                    <details>
                      <summary className="cursor-pointer font-medium">{t.recipe}</summary>
                      <pre className="max-h-60 overflow-auto bg-slate-50 p-2">
                        {JSON.stringify(
                          preview.plan.recipes.map(({ operationId, steps, teardownSteps }) => ({
                            operationId,
                            steps,
                            teardownSteps,
                          })),
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  </div>

                  {!detail?.applied ? (
                    <button
                      type="button"
                      className={primary}
                      disabled={busy || preview.plan.validatedCount === 0}
                      onClick={() =>
                        void withAction(async () => {
                          if (!forecast) return;
                          await api.applyAdaptation(forecast.id, preview.id);
                          setDetail({ ...detail!, applied: true });
                          await onTestChanges();
                        })
                      }
                    >
                      {t.apply}
                    </button>
                  ) : (
                    !comparison?.adaptedRunId && (
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <span className="font-medium text-emerald-800">{t.applied}</span>
                        <button
                          type="button"
                          className={primary}
                          disabled={busy || preview.plan.validatedCount === 0}
                          onClick={() =>
                            void withAction(async () => {
                              if (!forecast) return;
                              const result = await api.runAdaptation(forecast.id);
                              setDetail({ ...detail!, comparison: result.comparison });
                              await onTestChanges();
                            })
                          }
                        >
                          <Play className="h-3.5 w-3.5" />
                          {t.run}
                        </button>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          </details>
        </section>
      )}

      {/* =====================================================================
          KHỐI 3 — KẾT QUẢ "TRƯỚC ➔ SAU" (3A) & CHẤM ĐIỂM MENTOR (3B)
         ===================================================================== */}
      {comparison && score && (
        <>
          {/* KHỐI 3A: Hiệu quả Tự chữa cho QA (Before -> After) & Tư vấn QA Expert */}
          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">
                    3
                  </span>
                  {t.block3aTitle}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  <strong>{comparison.benchmarkSourceLabel ?? `${forecast?.baseTitle} → ${forecast?.targetTitle}`}</strong>{' '}
                  · <code>{comparison.targetBaseUrl}</code>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {forecast && (detail?.applied || phaseBDone) && onOpenSpecInStudio && (
                  <button
                    type="button"
                    onClick={() => onOpenSpecInStudio(forecast.targetSpecId)}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {lang === 'vi' ? 'Mở Bộ Test V2 Ở Tab 2' : 'Open V2 Suite in Tab 2'}
                  </button>
                )}
                {forecast && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void withAction(async () => {
                        setRunningPhase('ADVISORY');
                        try {
                          const res = await api.getExpertImpactAdvisory(forecast.id, lang);
                          setAdvisory(res.advisory);
                        } finally {
                          setRunningPhase('IDLE');
                        }
                      })
                    }
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {runningPhase === 'ADVISORY' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {g.expertAdvisoryBtn}
                  </button>
                )}
              </div>
            </div>

            {/* Visual Before -> After Comparison Banner */}
            <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] items-stretch">
              <div className="rounded-md border border-rose-200 bg-rose-50/60 p-3.5 space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wide text-rose-800">
                  {lang === 'vi' ? 'Trước tự chữa · Bộ test V1 chạy trên V2' : 'Before Healing · V1 Suite on V2'}
                </div>
                <div className="text-xl font-bold tabular-nums text-rose-950">
                  {brokenOnV1ProbeCount}{' '}
                  <span className="text-xs font-medium text-rose-800">
                    {lang === 'vi' ? 'bài test bị vỡ hợp đồng' : 'broken test(s)'}
                  </span>
                </div>
                <p className="text-xs text-rose-900/80">
                  {lang === 'vi'
                    ? `+ ${passedOnV1ProbeCount} bài test vẫn chạy PASS ổn định trên Server V2.`
                    : `+ ${passedOnV1ProbeCount} baseline test(s) still passed on V2.`}
                </p>
              </div>

              <div className="hidden md:flex items-center justify-center text-slate-400">
                <ArrowRight className="h-5 w-5" />
              </div>

              <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3.5 space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-800">
                  {lang === 'vi' ? 'Sau tự chữa · Bộ test đã nâng cấp lên V2' : 'After Self-Healing · Upgraded V2 Suite'}
                </div>
                {phaseBDone ? (
                  <>
                    <div className="text-xl font-bold tabular-nums text-emerald-950">
                      {healedPassCount + newEndpointPassCount + unchangedPassCount}{' '}
                      <span className="text-xs font-medium text-emerald-800">
                        {lang === 'vi' ? 'bài test PASS trên V2' : 'passing test(s) on V2'}
                      </span>
                    </div>
                    <p className="text-xs text-emerald-900">
                      {lang === 'vi'
                        ? `Tự vá PASS: ${healedPassCount} · Sinh mới API V2 PASS: ${newEndpointPassCount}/${newEndpointTotalCount} · Giữ nguyên PASS: ${unchangedPassCount}`
                        : `Healed PASS: ${healedPassCount} · New V2 API PASS: ${newEndpointPassCount}/${newEndpointTotalCount} · Stable PASS: ${unchangedPassCount}`}
                      {deprecatedCount > 0 &&
                        (lang === 'vi' ? ` · Đã gỡ API cũ: ${deprecatedCount}` : ` · Retired: ${deprecatedCount}`)}
                      {remainingFailCount > 0 &&
                        (lang === 'vi'
                          ? ` · Cần kiểm tra lại: ${remainingFailCount}`
                          : ` · Needs review: ${remainingFailCount}`)}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-slate-600 pt-1">
                    {lang === 'vi'
                      ? 'Chưa chạy Pha B — bấm nút xanh ở Khối 2 để tự động vá bộ test sang V2 và chạy lại.'
                      : 'Phase B not run yet — click the green button in Block 2 to self-heal and re-run on V2.'}
                  </p>
                )}
              </div>
            </div>

            {/* Report Downloads & Playwright HTML Report Links */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium text-slate-700">
                  {lang === 'vi' ? 'Xuất báo cáo hồi quy:' : 'Export regression report:'}
                </span>
                {['html', 'json', 'md'].map((format) => (
                  <a key={format} className={link} href={endpoint + '/report?format=' + format}>
                    {format.toUpperCase()}
                  </a>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {baseline?.snapshot.run.playwrightReportAvailable && forecast && (
                  <a
                    className={link}
                    target="_blank"
                    rel="noreferrer"
                    href={'/api/runs/' + forecast.baselineRunId + '/playwright-report/index.html'}
                  >
                    {t.baselineRun}
                  </a>
                )}
                <a
                  className={link}
                  target="_blank"
                  rel="noreferrer"
                  href={'/api/runs/' + comparison.probeRunId + '/playwright-report/index.html'}
                >
                  {t.originalRun}
                </a>
                {comparison.adaptedRunId && (
                  <a
                    className={link}
                    target="_blank"
                    rel="noreferrer"
                    href={'/api/runs/' + comparison.adaptedRunId + '/playwright-report/index.html'}
                  >
                    {t.adaptedRun}
                  </a>
                )}
              </div>
            </div>

            {/* QA Expert Impact Advisory Panel (SKILL: qa-expert-impact) */}
            {advisory && (
              <div className="rounded-md border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-indigo-950 flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-indigo-700" />
                    <span>
                      SKILL: {advisory.skillRoleUsed} • {lang === 'vi' ? 'Mức độ rủi ro' : 'Risk Level'}:{' '}
                      {advisory.riskLevel}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAdvisory(null)}
                    className="text-slate-600 hover:underline cursor-pointer"
                  >
                    {lang === 'vi' ? 'Ẩn' : 'Dismiss'}
                  </button>
                </div>
                <p className="text-slate-800 font-medium">{advisory.executiveSummary}</p>
                <div className="grid gap-2 md:grid-cols-2">
                  <div className="bg-white border border-indigo-100 rounded p-2.5 space-y-1">
                    <div className="font-semibold text-amber-900">
                      {lang === 'vi'
                        ? 'Phân tích False Positive & Thu hẹp biên:'
                        : 'False Positive & Bound-Tightening Insights:'}
                    </div>
                    <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-700">
                      {advisory.falsePositiveWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="bg-white border border-indigo-100 rounded p-2.5 space-y-1">
                    <div className="font-semibold text-indigo-900">
                      {lang === 'vi' ? 'Khuyến nghị thích ứng V2 & Yêu cầu SRS:' : 'V2 Adaptation Recommendations:'}
                    </div>
                    <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-700">
                      {advisory.adaptationTips.map((tip, i) => (
                        <li key={i}>
                          <code>{tip.operationId}</code>: {tip.advice}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* KHỐI 3B: Chấm điểm Thuật toán Dự đoán (Precision / Recall / F1 — Báo cáo Mentor) */}
          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">{t.block3bTitle}</h3>
              <span className="text-xs text-slate-500">{t.percentNote}</span>
            </div>

            {/* Plain-Language Auto-Conclusion Banner */}
            <div
              className={`rounded-md border p-3.5 text-xs space-y-1 ${
                score.falseNegatives === 0 && (!cm || cm.missedChanges === 0)
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                  : 'border-amber-200 bg-amber-50/70 text-amber-950'
              }`}
            >
              <div className="font-bold">
                {lang === 'vi'
                  ? 'Kết luận nhanh (dễ hiểu cho Báo cáo / Mentor):'
                  : 'Plain-Language Evaluation Summary:'}
              </div>
              {cm && (
                <p>
                  {lang === 'vi'
                    ? `• Tầng 1 (Phát hiện đổi hợp đồng): Nhận diện ${cm.detectedChanges}/${cm.totalChanges} (${cm.changeCoveragePct}%) điểm thay đổi giữa V1 và V2 (Bỏ sót: ${cm.missedChanges}).`
                    : `• Tier 1 (Contract changes): Detected ${cm.detectedChanges}/${cm.totalChanges} (${cm.changeCoveragePct}%) V1 → V2 modifications (Missed: ${cm.missedChanges}).`}
                </p>
              )}
              <p>
                {lang === 'vi'
                  ? `• Tầng 2 (Khoanh vùng bài test vỡ): Bắt trúng ${score.truePositives}/${score.truePositives + score.falseNegatives} bài bị vỡ thực tế (Recall = ${pct(score.recall)}, Bỏ sót FN = ${score.falseNegatives})${
                      score.falsePositives > 0
                        ? `; có ${score.falsePositives} bài được khoanh vùng kiểm tra phòng ngừa nhưng chạy thật vẫn PASS an toàn (FP = ${score.falsePositives}, Precision = ${pct(score.precision)})`
                        : `, không dư cảnh báo giả nào (FP = 0, Precision = ${pct(score.precision)})`
                    } · Điểm cân bằng F1 = ${pct(score.f1)}.`
                  : `• Tier 2 (Breakage prediction): Caught ${score.truePositives}/${score.truePositives + score.falseNegatives} broken test(s) (Recall = ${pct(score.recall)}, Missed FN = ${score.falseNegatives})${
                      score.falsePositives > 0
                        ? `; ${score.falsePositives} flagged test(s) still passed safely on V2 (FP = ${score.falsePositives}, Precision = ${pct(score.precision)})`
                        : `, with zero false alarms (FP = 0, Precision = ${pct(score.precision)})`
                    } · F1 = ${pct(score.f1)}.`}
              </p>
            </div>

            {/* Tier 1: Contract Change-Level Detection Coverage */}
            {cm && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                  {g.changeLevelHeading}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span>
                    {g.changesCoveredLabel}:{' '}
                    <strong className="text-emerald-800">
                      {cm.detectedChanges}/{cm.totalChanges} ({cm.changeCoveragePct}%)
                    </strong>
                  </span>
                  <span
                    className={`px-2 py-0.5 text-xs font-bold rounded border ${
                      cm.missedChanges === 0
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                        : 'bg-rose-100 text-rose-800 border-rose-200'
                    }`}
                  >
                    {g.missedChangesLabel}: {cm.missedChanges}
                  </span>
                </div>
                {cm.missedDetails.length > 0 && (
                  <ul className="list-disc list-inside text-xs text-rose-800">
                    {cm.missedDetails.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Tier 2: Substituted Formula Cards — Recall -> Precision -> F1 */}
            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-700">{g.testLevelHeading}</div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3">
                  <div className="text-xs font-semibold text-emerald-900">Recall = TP / (TP + FN)</div>
                  <div className="text-[11px] text-emerald-800">
                    {lang === 'vi'
                      ? 'Độ an toàn — Tỷ lệ bắt hết lỗi vỡ (không bỏ sót)'
                      : 'Safety — Share of real breakages caught'}
                  </div>
                  <div className="text-2xl font-bold tabular-nums text-emerald-950 mt-1">{pct(score.recall)}</div>
                  <div className="text-xs font-mono text-emerald-800 mt-0.5">
                    = {score.truePositives} / ({score.truePositives} + {score.falseNegatives}) ={' '}
                    {score.truePositives + score.falseNegatives > 0
                      ? `${score.truePositives}/${score.truePositives + score.falseNegatives}`
                      : 'N/A (0/0)'}
                  </div>
                </div>

                <div className="rounded-md border border-blue-200 bg-blue-50/60 p-3">
                  <div className="text-xs font-semibold text-blue-900">Precision = TP / (TP + FP)</div>
                  <div className="text-[11px] text-blue-800">
                    {lang === 'vi'
                      ? 'Độ chắt lọc — Tỷ lệ dự đoán vỡ trúng đích'
                      : 'Selectivity — Share of flagged tests that broke'}
                  </div>
                  <div className="text-2xl font-bold tabular-nums text-blue-950 mt-1">{pct(score.precision)}</div>
                  <div className="text-xs font-mono text-blue-800 mt-0.5">
                    = {score.truePositives} / ({score.truePositives} + {score.falsePositives}) ={' '}
                    {score.truePositives + score.falsePositives > 0
                      ? `${score.truePositives}/${score.truePositives + score.falsePositives}`
                      : 'N/A (0/0)'}
                  </div>
                </div>

                <div className="rounded-md border border-indigo-200 bg-indigo-50/60 p-3">
                  <div className="text-xs font-semibold text-indigo-900">F1 = 2·TP / (2·TP + FP + FN)</div>
                  <div className="text-[11px] text-indigo-800">
                    {lang === 'vi'
                      ? 'Điểm cân bằng tổng hợp giữa Recall & Precision'
                      : 'Harmonic balance of Recall & Precision'}
                  </div>
                  <div className="text-2xl font-bold tabular-nums text-indigo-950 mt-1">{pct(score.f1)}</div>
                  <div className="text-xs font-mono text-indigo-800 mt-0.5">
                    = {2 * score.truePositives} / ({2 * score.truePositives} + {score.falsePositives} +{' '}
                    {score.falseNegatives}) ={' '}
                    {2 * score.truePositives + score.falsePositives + score.falseNegatives > 0
                      ? `${2 * score.truePositives}/${2 * score.truePositives + score.falsePositives + score.falseNegatives}`
                      : 'N/A (0/0)'}
                  </div>
                </div>
              </div>

              {/* Click-to-Filter 5-Bucket Confusion Matrix */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(
                  [
                    [
                      'TP',
                      lang === 'vi' ? 'TP (Bắt đúng lỗi vỡ)' : 'TP (True Positive)',
                      score.truePositives,
                      lang === 'vi' ? 'Dự đoán vỡ · Chạy thật vỡ đúng' : 'Forecast Impacted · Probe Broken',
                    ],
                    [
                      'FP',
                      `FP (${t.fp})`,
                      score.falsePositives,
                      lang === 'vi' ? 'Dự đoán vỡ · Chạy thật vẫn PASS' : 'Forecast Impacted · Probe Passed',
                    ],
                    [
                      'FN',
                      `FN (${t.fn})`,
                      score.falseNegatives,
                      lang === 'vi' ? 'Dự đoán an toàn · Chạy thật bị vỡ' : 'Forecast Safe · Probe Broken',
                    ],
                    [
                      'TN',
                      lang === 'vi' ? 'TN (An toàn đúng)' : 'TN (True Negative)',
                      score.trueNegatives,
                      lang === 'vi' ? 'Dự đoán an toàn · Chạy thật PASS' : 'Forecast Safe · Probe Passed',
                    ],
                    [
                      'UNKNOWN',
                      t.unknown,
                      score.unverified,
                      lang === 'vi' ? 'Lỗi Server 500 / Chưa xác minh' : 'Server 500 / Non-PASS Baseline',
                    ],
                  ] as const
                ).map(([code, label, val, desc]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      const next = filter === code ? 'ALL' : code;
                      setFilter(next);
                      if (next !== 'ALL') setEvidenceOpen(true);
                    }}
                    className={`text-left rounded-md border p-2.5 cursor-pointer transition-colors ${
                      filter === code
                        ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600'
                        : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-700">{label}</div>
                    <div className="text-xl font-bold tabular-nums text-slate-900">{val}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Collapsible Per-Test Evidence Table (auto-expands when clicking TP/FP/FN/TN/UNKNOWN cards) */}
            <details
              open={evidenceOpen}
              onToggle={(event) => setEvidenceOpen(event.currentTarget.open)}
              className="rounded-md border border-slate-200 bg-slate-50/50 p-3"
            >
              <summary className="cursor-pointer text-xs font-semibold text-slate-700 select-none">
                {lang === 'vi'
                  ? `Xem bảng bằng chứng chi tiết từng bài test (${compareRows.length}/${comparison.rows.length} dòng${filter !== 'ALL' ? ` · Đang lọc: ${filter}` : ''})`
                  : `Inspect per-test evidence table (${compareRows.length}/${comparison.rows.length} rows${filter !== 'ALL' ? ` · Filter: ${filter}` : ''})`}
              </summary>

              <div className="mt-3 space-y-3">
                <label className="block max-w-xs text-xs font-medium text-slate-700">
                  {t.compareFilter}
                  <select className={control} value={filter} onChange={(event) => setFilter(event.target.value)}>
                    <option value="ALL">{t.every}</option>
                    <option value="TP">TP (True Positives)</option>
                    <option value="FP">FP ({t.fp})</option>
                    <option value="FN">FN ({t.fn})</option>
                    <option value="TN">TN (True Negatives)</option>
                    <option value="UNKNOWN">{t.unknown}</option>
                  </select>
                </label>

                <div className="max-h-96 overflow-auto rounded-md border border-slate-200 bg-white">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-100">
                      <tr>
                        {['Test', t.forecast, t.observed, t.reference, t.original, t.adapted, t.result, t.evidence].map(
                          (label) => (
                            <th key={label} className={cell}>
                              {label}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {compareRows.map((row) => (
                        <tr key={row.stableId} className="border-t border-slate-100">
                          <th scope="row" className={cell + ' font-mono'}>
                            {row.stableId}
                          </th>
                          <td className={cell}>{row.forecastImpact ? t.impacted : '—'}</td>
                          <td className={cell}>
                            {row.observedImpact === null ? '—' : row.observedImpact ? t.impacted : t.unaffected}
                          </td>
                          <td className={cell}>{row.baselineVerdict ?? '—'}</td>
                          <td className={cell}>{row.probeVerdict ?? '—'}</td>
                          <td className={cell}>{row.adaptedVerdict ?? '—'}</td>
                          <td className={cell + ' font-medium'}>{outcomes[row.outcome][lang === 'vi' ? 1 : 0]}</td>
                          <td className={cell + ' min-w-40 break-words'}>{row.evidence ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
