import React, { useEffect, useState } from 'react';
import { GitCompare, Lock, Play, Sparkles } from 'lucide-react';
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

const copy = {
  en: {
    change: 'Contract changes', history: 'Saved forecasts', newForecast: 'New forecast',
    baseline: 'Baseline snapshot', target: 'Target specification', choose: 'Choose…',
    prerequisites: 'Import the target specification and save a baseline in Test Runs.',
    analyze: 'Analyze changes', find: 'Find an operation, field or test', operation: 'Operation',
    field: 'Field', details: 'Change', direct: 'Direct tests', setup: 'Setup', teardown: 'Teardown',
    noChanges: 'No matching contract changes.', selection: 'Regression selection', affected: 'Affected tests',
    all: 'All tests', selected: 'selected', notes: 'Forecast notes', lock: 'Lock forecast',
    locked: 'Forecast locked', download: 'Download forecast', baselineFile: 'Baseline JSON',
    execution: 'Live regression', url: 'Target server base URL', probe: 'Run original suite',
    scope: 'The probe runs every eligible baseline test to check for missed impacts. The adapted run uses the locked selection and tests for new endpoints.',
    historical: 'This baseline predates execution-time snapshots. Its saved test definitions may differ from those used in the original run.',
    preview: 'Preview adaptations', apply: 'Apply preview', applied: 'Adaptation applied',
    run: 'Run adapted suite', processing: 'Processing…', review: 'Review the requests, assertions and setup used by the proposed suite.',
    reference: 'Reference', proposed: 'Proposed', ready: 'Ready to run', reviewNeeded: 'Review required',
    retained: 'Existing protected test', newTest: 'New test', recipe: 'Setup and teardown recipes',
    outcome: 'Outcome comparison', originalRun: 'Original suite · Playwright', adaptedRun: 'Adapted suite · Playwright',
    baselineRun: 'Baseline · Playwright', compareFilter: 'Filter results', every: 'All results',
    fp: 'False positives', fn: 'False negatives', unknown: 'Unverified', result: 'Assessment',
    evidence: 'Evidence', forecast: 'Forecast', observed: 'Observed', original: 'Probe', adapted: 'Adapted',
    impacted: 'Affected', unaffected: 'No observed impact', percentNote: 'Scores cover verified baseline tests. Unverified rows are excluded.',
  },
  vi: {
    change: 'Thay đổi hợp đồng', history: 'Dự báo đã lưu', newForecast: 'Dự báo mới',
    baseline: 'Mốc kết quả', target: 'Đặc tả mới', choose: 'Chọn…',
    prerequisites: 'Nhập đặc tả mới và lưu mốc kết quả từ mục Kết quả chạy.',
    analyze: 'Phân tích thay đổi', find: 'Tìm endpoint, trường hoặc mã test', operation: 'Endpoint',
    field: 'Trường', details: 'Thay đổi', direct: 'Test trực tiếp', setup: 'Chuẩn bị', teardown: 'Dọn dẹp',
    noChanges: 'Không có thay đổi phù hợp.', selection: 'Chọn test hồi quy', affected: 'Test bị ảnh hưởng',
    all: 'Tất cả test', selected: 'đã chọn', notes: 'Ghi chú dự báo', lock: 'Khóa dự báo',
    locked: 'Đã khóa dự báo', download: 'Tải dự báo', baselineFile: 'Mốc kết quả JSON',
    execution: 'Chạy hồi quy', url: 'URL máy chủ API mới', probe: 'Chạy bộ test gốc',
    scope: 'Lượt kiểm chứng chạy toàn bộ test đủ điều kiện ở mốc tham chiếu để tìm ca bị bỏ sót. Lượt chạy sau cập nhật dùng danh sách đã chốt và test cho endpoint mới.',
    historical: 'Mốc cũ được tạo trước khi hệ thống lưu dữ liệu đầu vào tại thời điểm chạy. Nội dung test đã lưu có thể khác lượt chạy gốc.',
    preview: 'Xem đề xuất cập nhật', apply: 'Áp dụng đề xuất', applied: 'Đã áp dụng đề xuất',
    run: 'Chạy bộ test đã cập nhật', processing: 'Đang xử lý…',
    review: 'Kiểm tra request, điều kiện kiểm thử và các bước chuẩn bị trước khi áp dụng.',
    reference: 'Tham chiếu', proposed: 'Đề xuất', ready: 'Sẵn sàng chạy', reviewNeeded: 'Cần xem lại',
    retained: 'Test đã được bảo vệ', newTest: 'Test mới', recipe: 'Recipe chuẩn bị và dọn dẹp',
    outcome: 'Đối chiếu kết quả', originalRun: 'Bộ test gốc · Playwright', adaptedRun: 'Bộ test cập nhật · Playwright',
    baselineRun: 'Mốc kết quả · Playwright', compareFilter: 'Lọc kết quả', every: 'Tất cả kết quả',
    fp: 'Dự báo thừa', fn: 'Dự báo bỏ sót', unknown: 'Chưa xác minh', result: 'Nhận định',
    evidence: 'Bằng chứng', forecast: 'Dự báo', observed: 'Quan sát', original: 'Test gốc', adapted: 'Đã cập nhật',
    impacted: 'Có ảnh hưởng', unaffected: 'Chưa thấy ảnh hưởng', percentNote: 'Chỉ tính điểm trên các test tham chiếu đã xác minh.',
  },
} as const;

const outcomes: Record<RegressionOutcome, [string, string]> = {
  UNCHANGED_PASS: ['Stable', 'Ổn định'],
  HEALED_PASS: ['Passes after adaptation', 'Đạt sau cập nhật'],
  INTENTIONAL_BREAKING: ['Contract incompatibility', 'Sai lệch do đổi hợp đồng'],
  TRUE_REGRESSION: ['Regression', 'Lỗi hồi quy'],
  NEW_ENDPOINT_PASS: ['New endpoint passes', 'Endpoint mới đạt'],
  NEW_ENDPOINT_FAIL: ['New endpoint fails', 'Endpoint mới thất bại'],
  DEPRECATED: ['Endpoint retired', 'Endpoint đã bỏ'],
  UNVERIFIED: ['Unverified', 'Chưa xác minh'],
};

const card = 'rounded-lg border border-slate-200 bg-white p-5 space-y-4';
const control = 'mt-1 block w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';
const button = 'inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex items-center gap-2 rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50';
const link = 'font-medium text-blue-700 hover:underline';
const cell = 'p-2.5 align-top';

function reviewFields(test: TestCase | undefined) {
  if (!test) return null;
  return { request: test.request, assertions: test.assertions.map(({ id, ...assertion }) => assertion),
    setup: test.setupSteps, teardown: test.teardownSteps };
}

interface Props {
  lang: Lang;
  specs: CleanSpec[];
  baselines: BaselineRecord[];
  onTestChanges: () => Promise<void>;
}

export function ChangeRegression({ lang, specs, baselines, onTestChanges }: Props) {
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
  const [targetUrl, setTargetUrl] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.listForecasts().then(({ forecasts }) => {
      if (!cancelled) setForecasts(forecasts);
    }).catch((err: Error) => {
      if (!cancelled) setError(err.message);
    });
    return () => { cancelled = true; };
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
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };

  const clearAnalysis = () => {
    setAnalysis(undefined);
    setSelected([]);
    setQuery('');
    setError('');
  };

  const draftBaseline = baselines.find((baseline) => baseline.id === baselineId);
  const forecast = detail?.forecast;
  const baseline = forecast ? baselines.find((item) => item.id === forecast.baselineId) : draftBaseline;
  const report = forecast?.analysis ?? analysis;
  const comparison = detail?.comparison;
  const preview = detail?.preview;
  const endpoint = forecast && '/api/maintain/forecasts/' + forecast.id;
  const selectedIds = new Set(forecast?.selectedTestIds ?? selected);
  const match = query.trim().toLowerCase();
  const changes = report?.changeImpacts.filter((change) =>
    [change.operationId, change.field, change.summary, ...change.direct, ...change.setup, ...change.teardown]
      .some((part) => part.toLowerCase().includes(match))) ?? [];
  const baselineName = (item: BaselineRecord) => /^QG2 Official V1 Baseline$/i.test(item.name) ?
    (lang === 'vi' ? 'Mốc kết quả' : 'Baseline snapshot') : item.name;

  const openForecast = (id: string) => withAction(async () => {
    if (!id) {
      setDetail(undefined);
      setAdvisory(null);
      return;
    }
    const data = await api.getForecast(id);
    setDetail(data);
    setAdvisory(null);
    setTargetUrl(data.comparison?.targetBaseUrl ?? data.forecast.targetBaseUrl);
    setFilter('ALL');
    setQuery('');
  });
  const selectAffected = (value: MaintenanceAnalysisReport) =>
    setSelected(value.impacts.filter((item) => item.classification !== 'UNAFFECTED').map((item) => item.testCaseId));
  const pct = (value: number | null) => value === null ? '—' : (value * 100).toFixed(1) + '%';
  const score = comparison?.accuracy;
  const compareRows = comparison?.rows.filter((row) => {
    if (filter === 'TP') return row.forecastImpact && row.observedImpact === true;
    if (filter === 'FP') return row.forecastImpact && row.observedImpact === false;
    if (filter === 'FN') return !row.forecastImpact && row.observedImpact === true;
    if (filter === 'TN') return !row.forecastImpact && row.observedImpact === false;
    if (filter === 'UNKNOWN') return row.observedImpact === null && !row.outcome.startsWith('NEW_ENDPOINT');
    return true;
  }) ?? [];

  return (
    <div className="space-y-4" aria-busy={busy}>
      {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      {busy && <p role="status" className="text-sm text-blue-800">{t.processing}</p>}

      <section className={card}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold"><GitCompare className="h-4 w-4" />{t.change}</h2>
          {forecasts.length > 0 && <label className="block min-w-0 text-xs font-medium">
            {t.history}
            <select className={control} disabled={busy} value={forecast?.id ?? ''}
              onChange={(event) => void openForecast(event.target.value)}>
              <option value="">{t.newForecast}</option>
              {forecasts.map((item) => <option key={item.id} value={item.id}>
                {item.targetTitle} · {new Date(item.lockedAt).toLocaleString(lang)}
              </option>)}
            </select>
          </label>}
        </div>
        {forecast ? (
          <div className="flex flex-wrap gap-4 text-sm">
            <span><strong>{t.baseline}</strong> {baseline ? baselineName(baseline) : forecast.baseTitle}</span>
            <span><strong>{t.target}</strong> {forecast.targetTitle}</span>
            {baseline && <a className={link} href={'/api/baselines/' + baseline.id + '/export'}>{t.baselineFile}</a>}
          </div>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="block min-w-0 space-y-1 text-sm font-medium">{t.baseline}
                <select className={control} disabled={busy} value={baselineId} onChange={(event) => {
                  setBaselineId(event.target.value);
                  if (baselines.find((item) => item.id === event.target.value)?.specId === targetId) setTargetId('');
                  clearAnalysis();
                }}>
                  <option value="">{t.choose}</option>
                  {baselines.map((item) => <option key={item.id} value={item.id}>
                    {baselineName(item)} · {new Date(item.lockedAt).toLocaleString(lang)}
                  </option>)}
                </select>
              </label>
              <label className="block min-w-0 space-y-1 text-sm font-medium">{t.target}
                <select className={control} disabled={busy} value={targetId}
                  onChange={(event) => { setTargetId(event.target.value); clearAnalysis(); }}>
                  <option value="">{t.choose}</option>
                  {specs.filter((spec) => spec.id !== draftBaseline?.specId).map((spec) =>
                    <option key={spec.id} value={spec.id}>{specLabel(spec)}</option>)}
                </select>
              </label>
            </div>
            {(baselines.length === 0 || specs.length < 2) && <p className="text-sm text-slate-600">{t.prerequisites}</p>}
            <button type="button" className={primary} disabled={busy || !baselineId || !targetId}
              onClick={() => void withAction(async () => {
                const result = await api.analyzeForecast(baselineId, targetId);
                setAnalysis(result);
                selectAffected(result);
              })}>{t.analyze}</button>
          </>
        )}
        {report && <>
          <input type="search" className={control} aria-label={t.find} placeholder={t.find} value={query}
            onChange={(event) => setQuery(event.target.value)} />
          {changes.length === 0 ? <p className="text-sm text-slate-600">{t.noChanges}</p> : (
            <div className="max-h-96 overflow-auto rounded-md border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100"><tr>
                  {[t.operation, t.field, t.details, t.direct, t.setup, t.teardown].map((label) => <th key={label} className={cell}>{label}</th>)}
                </tr></thead>
                <tbody>{changes.map((change, index) => (
                  <tr key={index} className="border-t border-slate-100">
                    <th scope="row" className={cell + ' font-mono'}>{change.operationId}</th>
                    <td className={cell + ' font-mono'}>{change.field}</td>
                    <td className={cell}>{change.summary}</td>
                    {[change.direct, change.setup, change.teardown].map((ids, col) => (
                      <td key={col} className={cell}>
                        {ids.length > 0 ? <details><summary className="cursor-pointer">{ids.length}</summary>
                          <ul className="mt-2 space-y-1 font-mono">{ids.map((id) => <li key={id}>{id}</li>)}</ul>
                        </details> : '—'}
                      </td>
                    ))}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>}
      </section>

      {report && <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t.selection}</h2>
          <span className="text-sm text-slate-600">{selectedIds.size}/{report.summary.totalBaseTests} {t.selected}</span>
        </div>
        {forecast ? (
          <p className="flex flex-wrap items-center gap-3 text-sm">
            <Lock className="h-4 w-4" />{t.locked} · {new Date(forecast.lockedAt).toLocaleString(lang)}
            <a className={link} href={endpoint + '/export'}>{t.download}</a>
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => selectAffected(report)}>{t.affected}</button>
            <button type="button" className={button} disabled={busy}
              onClick={() => setSelected(report.impacts.map((item) => item.testCaseId))}>{t.all}</button>
          </div>
        )}
        <fieldset disabled={busy || Boolean(forecast)} aria-label={t.selection}
          className="max-h-64 space-y-2 overflow-auto rounded-md border border-slate-200 p-3">
          {report.impacts.map((item) => <label key={item.testCaseId} className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={selectedIds.has(item.testCaseId)} onChange={(event) => {
              const checked = event.target.checked;
              setSelected((ids) => checked ? [...ids, item.testCaseId] : ids.filter((id) => id !== item.testCaseId));
            }} />
            <span><span className="font-mono text-slate-700">{item.stableId}</span> · {item.title}
              {item.reasons.length > 0 && <span className="block text-slate-500">{item.reasons.join(' · ')}</span>}
            </span>
          </label>)}
        </fieldset>
        {forecast ? forecast.notes && <p className="text-sm text-slate-600">{forecast.notes}</p> : <>
          <label className="block space-y-1 text-sm">{t.notes}
            <textarea className={control} rows={2} maxLength={2000} disabled={busy} value={notes}
              onChange={(event) => setNotes(event.target.value)} />
          </label>
          <button type="button" className={primary} disabled={busy || selected.length === 0}
            onClick={() => void withAction(async () => {
              const { forecast: saved } = await api.lockForecast(baselineId, targetId, selected, notes);
              setForecasts((items) => [saved, ...items]);
              setDetail({ forecast: saved, applied: false });
              setTargetUrl(saved.targetBaseUrl);
            })}><Lock className="h-4 w-4" />{t.lock}</button>
        </>}
      </section>}

      {forecast && <section className={card}>
        <h2 className="font-semibold">{t.execution}</h2>
        <p className="text-sm text-slate-600">{t.scope}</p>
        {!forecast.baselineInputsRecorded && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">{t.historical}</p>}
        {!comparison && (
          <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
            event.preventDefault();
            void withAction(async () => {
              const result = await api.probeForecast(forecast.id, targetUrl);
              setDetail({ forecast, comparison: result.comparison, applied: false });
            });
          }}>
            <label className="grow space-y-1 text-sm font-medium">{t.url}
              <input type="url" className={control} value={targetUrl} required disabled={busy}
                onChange={(event) => setTargetUrl(event.target.value)} />
            </label>
            <button type="submit" className={primary} disabled={busy}><Play className="h-4 w-4" />{t.probe}</button>
          </form>
        )}
        {comparison && !detail.applied && <button type="button" className={button} disabled={busy}
          onClick={() => void withAction(async () => {
            const result = await api.previewAdaptation(forecast.id);
            setDetail({ ...detail, preview: result.preview });
          })}>{t.preview}</button>}
        {preview && <>
          <p className="text-sm text-slate-600">{t.review}</p>
          <div className="max-h-80 space-y-2 overflow-auto rounded-md border border-slate-200 p-3 text-xs">
            {preview.plan.testCases.map((test) => {
              const original = baseline?.snapshot.testCases.find((item) => item.stableId === test.stableId);
              const content = (item: TestCase | undefined) => JSON.stringify(reviewFields(item), null, 2) ?? '';
              return <details key={test.id} className="rounded border border-slate-200 p-2">
                <summary className="cursor-pointer">
                  <span className="font-mono">{test.stableId}</span> · {test.validation?.valid && test.enabled ? t.ready : t.reviewNeeded}
                  {!original && ' · ' + t.newTest}
                </summary>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div><strong>{t.reference}</strong><pre className="mt-1 max-h-64 overflow-auto bg-slate-50 p-2">{original ? content(original) : '—'}</pre></div>
                  <div><strong>{t.proposed}</strong><pre className="mt-1 max-h-64 overflow-auto bg-slate-50 p-2">{content(test)}</pre></div>
                </div>
                {test.validation?.issues.length ? <ul className="mt-2 list-inside list-disc">
                  {test.validation.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}
                </ul> : null}
              </details>;
            })}
            <details><summary className="cursor-pointer font-medium">{t.recipe}</summary>
              <pre className="max-h-64 overflow-auto bg-slate-50 p-2">{JSON.stringify(preview.plan.recipes.map(
                ({ operationId, steps, teardownSteps }) => ({ operationId, steps, teardownSteps })), null, 2)}</pre>
            </details>
          </div>
          {!detail.applied ? (
            <button type="button" className={primary} disabled={busy || preview.plan.validatedCount === 0}
              onClick={() => void withAction(async () => {
                await api.applyAdaptation(forecast.id, preview.id);
                setDetail({ ...detail, applied: true });
                await onTestChanges();
              })}>{t.apply}</button>
          ) : !comparison?.adaptedRunId && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>{t.applied}</span>
              <button type="button" className={primary} disabled={busy || preview.plan.validatedCount === 0}
                onClick={() => void withAction(async () => {
                  const result = await api.runAdaptation(forecast.id);
                  setDetail({ ...detail, comparison: result.comparison });
                  await onTestChanges();
                })}><Play className="h-4 w-4" />{t.run}</button>
            </div>
          )}
        </>}
      </section>}

      {comparison && score && <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">{t.outcome}</h2>
            <p className="text-xs text-slate-500">
              Source: <strong>{comparison.benchmarkSourceLabel ?? `${forecast?.baseTitle} → ${forecast?.targetTitle}`}</strong> · Target: <code>{comparison.targetBaseUrl}</code>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {forecast && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void withAction(async () => {
                  const res = await api.getExpertImpactAdvisory(forecast.id, lang);
                  setAdvisory(res.advisory);
                })}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {g.expertAdvisoryBtn}
              </button>
            )}
            {['html', 'json', 'md'].map((format) =>
              <a key={format} className={link} href={endpoint + '/report?format=' + format}>{format.toUpperCase()}</a>)}
          </div>
        </div>

        {/* Tier 1: Contract Change-Level Detection Coverage (Missed Changes Rubric Metric) */}
        {comparison.changeMetrics && (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              {g.changeLevelHeading}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span>
                {g.changesCoveredLabel}:{' '}
                <strong className="text-emerald-800">
                  {comparison.changeMetrics.detectedChanges}/{comparison.changeMetrics.totalChanges} ({comparison.changeMetrics.changeCoveragePct}%)
                </strong>
              </span>
              <span
                className={`px-2 py-0.5 text-xs font-bold rounded border ${
                  comparison.changeMetrics.missedChanges === 0
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : 'bg-rose-100 text-rose-800 border-rose-200'
                }`}
              >
                {g.missedChangesLabel}: {comparison.changeMetrics.missedChanges}
              </span>
            </div>
            {comparison.changeMetrics.missedDetails.length > 0 && (
              <ul className="list-disc list-inside text-xs text-rose-800">
                {comparison.changeMetrics.missedDetails.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            )}
          </div>
        )}

        {/* Tier 2: 2x2 Confusion Matrix + Substituted Precision / Recall / F1 Formulas */}
        <div className="space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            {g.testLevelHeading}
          </div>

          {/* Live Substituted Formula Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-md border border-blue-200 bg-blue-50/60 p-3">
              <div className="text-xs font-semibold text-blue-900">Precision = TP / (TP + FP)</div>
              <div className="text-2xl font-bold tabular-nums text-blue-950 mt-0.5">{pct(score.precision)}</div>
              <div className="text-xs font-mono text-blue-800 mt-0.5">
                = {score.truePositives} / ({score.truePositives} + {score.falsePositives}) ={' '}
                {score.truePositives + score.falsePositives > 0
                  ? `${score.truePositives}/${score.truePositives + score.falsePositives}`
                  : 'N/A (0/0)'}
              </div>
            </div>

            <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3">
              <div className="text-xs font-semibold text-emerald-900">Recall = TP / (TP + FN)</div>
              <div className="text-2xl font-bold tabular-nums text-emerald-950 mt-0.5">{pct(score.recall)}</div>
              <div className="text-xs font-mono text-emerald-800 mt-0.5">
                = {score.truePositives} / ({score.truePositives} + {score.falseNegatives}) ={' '}
                {score.truePositives + score.falseNegatives > 0
                  ? `${score.truePositives}/${score.truePositives + score.falseNegatives}`
                  : 'N/A (0/0)'}
              </div>
            </div>

            <div className="rounded-md border border-indigo-200 bg-indigo-50/60 p-3">
              <div className="text-xs font-semibold text-indigo-900">F1 = 2·TP / (2·TP + FP + FN)</div>
              <div className="text-2xl font-bold tabular-nums text-indigo-950 mt-0.5">{pct(score.f1)}</div>
              <div className="text-xs font-mono text-indigo-800 mt-0.5">
                = {2 * score.truePositives} / ({2 * score.truePositives} + {score.falsePositives} + {score.falseNegatives}) ={' '}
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
                ['TP', 'TP (True Positive)', score.truePositives, 'Forecast Impacted · Probe Impacted'],
                ['FP', `FP (${t.fp})`, score.falsePositives, 'Forecast Impacted · Probe Passed'],
                ['FN', `FN (${t.fn})`, score.falseNegatives, 'Forecast Safe · Probe Broken'],
                ['TN', 'TN (True Negative)', score.trueNegatives, 'Forecast Safe · Probe Passed'],
                ['UNKNOWN', t.unknown, score.unverified, 'Server 500 / Non-PASS Baseline'],
              ] as const
            ).map(([code, label, val, desc]) => (
              <button
                key={code}
                type="button"
                onClick={() => setFilter((prev) => (prev === code ? 'ALL' : code))}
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

        {/* QA Expert Impact Advisory Panel (SKILL: qa-expert-impact) */}
        {advisory && (
          <div className="rounded-md border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-indigo-950 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-700" />
                <span>
                  SKILL: {advisory.skillRoleUsed} • {lang === 'vi' ? 'Mức độ rủi ro' : 'Risk Level'}: {advisory.riskLevel}
                </span>
              </div>
              <button type="button" onClick={() => setAdvisory(null)} className="text-slate-600 hover:underline cursor-pointer">
                {lang === 'vi' ? 'Đóng' : 'Dismiss'}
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
                  {advisory.falsePositiveWarnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              </div>
              <div className="bg-white border border-indigo-100 rounded p-2.5 space-y-1">
                <div className="font-semibold text-indigo-900">
                  {lang === 'vi'
                    ? 'Khuyến nghị thích ứng V2 & Yêu cầu SRS:'
                    : 'V2 Adaptation Recommendations:'}
                </div>
                <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-700">
                  {advisory.adaptationTips.map((tip, i) => (
                    <li key={i}><code>{tip.operationId}</code>: {tip.advice}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <p>{t.percentNote}</p>
          <div className="flex flex-wrap gap-3">
            {baseline?.snapshot.run.playwrightReportAvailable && forecast && <a className={link} target="_blank" rel="noreferrer"
              href={'/api/runs/' + forecast.baselineRunId + '/playwright-report/index.html'}>{t.baselineRun}</a>}
            <a className={link} target="_blank" rel="noreferrer"
              href={'/api/runs/' + comparison.probeRunId + '/playwright-report/index.html'}>{t.originalRun}</a>
            {comparison.adaptedRunId && <a className={link} target="_blank" rel="noreferrer"
              href={'/api/runs/' + comparison.adaptedRunId + '/playwright-report/index.html'}>{t.adaptedRun}</a>}
          </div>
        </div>
        <label className="block max-w-xs text-xs font-medium">{t.compareFilter}
          <select className={control} value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="ALL">{t.every}</option>
            <option value="TP">TP (True Positives)</option>
            <option value="FP">FP ({t.fp})</option>
            <option value="FN">FN ({t.fn})</option>
            <option value="TN">TN (True Negatives)</option>
            <option value="UNKNOWN">{t.unknown}</option>
          </select>
        </label>
        <div className="max-h-96 overflow-auto rounded-md border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100"><tr>
              {['Test', t.forecast, t.observed, t.reference, t.original, t.adapted, t.result, t.evidence]
                .map((label) => <th key={label} className={cell}>{label}</th>)}
            </tr></thead>
            <tbody>{compareRows.map((row) => <tr key={row.stableId} className="border-t border-slate-100">
              <th scope="row" className={cell + ' font-mono'}>{row.stableId}</th>
              <td className={cell}>{row.forecastImpact ? t.impacted : '—'}</td>
              <td className={cell}>{row.observedImpact === null ? '—' : row.observedImpact ? t.impacted : t.unaffected}</td>
              <td className={cell}>{row.baselineVerdict ?? '—'}</td>
              <td className={cell}>{row.probeVerdict ?? '—'}</td>
              <td className={cell}>{row.adaptedVerdict ?? '—'}</td>
              <td className={cell + ' font-medium'}>{outcomes[row.outcome][lang === 'vi' ? 1 : 0]}</td>
              <td className={cell + ' min-w-40 break-words'}>{row.evidence ?? '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
    </div>
  );
}

