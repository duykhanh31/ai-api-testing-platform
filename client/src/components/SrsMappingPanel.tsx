import React, { useEffect, useState } from 'react';
import {
  FileText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  Upload,
  Lock,
  ArrowRight,
} from 'lucide-react';
import { api, type CleanSpec } from '../api';
import { dict, type Lang } from '../i18n';
import type {
  RtmCoverageStatus,
  SrsCoverageReport,
  SrsDocumentRecord,
  TestCase,
} from '../../../shared/types';

const STATUS_BADGE: Record<RtmCoverageStatus, string> = {
  COVERED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  RULE_GAP: 'bg-amber-100 text-amber-900 border-amber-300',
  MISSING_API: 'bg-rose-100 text-rose-800 border-rose-200',
  UNMAPPED_API: 'bg-slate-100 text-slate-700 border-slate-300',
};

interface Props {
  lang: Lang;
  activeSpec: CleanSpec;
  testCasesCount: number;
  onTestsChanged?: (tests: TestCase[]) => void;
  onNavigateToStudio: (operationId?: string) => void;
}

export function SrsMappingPanel({
  lang,
  activeSpec,
  testCasesCount,
  onTestsChanged,
  onNavigateToStudio,
}: Props) {
  const t = dict[lang];
  const [srs, setSrs] = useState<SrsDocumentRecord | null>(null);
  const [report, setReport] = useState<SrsCoverageReport | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [rawText, setRawText] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | RtmCoverageStatus>('ALL');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setMsg(null);
    setErr(null);
    api
      .getSrs(activeSpec.id)
      .then((res) => {
        if (cancelled) return;
        setSrs(res.srs);
        setReport(res.coverageReport);
      })
      .catch(() => {
        if (!cancelled) {
          setSrs(null);
          setReport(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpec.id, testCasesCount]);

  const handleLoadTemplate = async (template: 'minishop' | 'commerce') => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.importSrs(activeSpec.id, { template });
      setSrs(res.srs);
      setReport(res.coverageReport);
      setShowEditor(false);
      setMsg(
        lang === 'vi'
          ? `Đã nạp "${res.srs.title}" (${res.coverageReport.totalRequirements} yêu cầu) và đối chiếu Rule-based với Swagger.`
          : `Loaded "${res.srs.title}" (${res.coverageReport.totalRequirements} requirements) and mapped against Swagger.`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleImportCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawText.trim()) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.importSrs(activeSpec.id, {
        title: titleInput.trim() || undefined,
        rawContent: rawText,
      });
      setSrs(res.srs);
      setReport(res.coverageReport);
      setShowEditor(false);
      setMsg(
        res.usedAi
          ? lang === 'vi'
            ? `Đã bóc tách ${res.coverageReport.totalRequirements} yêu cầu qua SKILL: qa-srs-mapper và đối chiếu RTM.`
            : `Extracted ${res.coverageReport.totalRequirements} requirements via SKILL: qa-srs-mapper and built RTM.`
          : lang === 'vi'
            ? `Đã phân tích tất định ${res.coverageReport.totalRequirements} yêu cầu SRS.`
            : `Deterministically parsed ${res.coverageReport.totalRequirements} SRS requirements.`,
      );
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const content = await file.text();
    setTitleInput(file.name.replace(/\.[^.]+$/, ''));
    setRawText(content);
    setShowEditor(true);
  };

  const handleApprove = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.approveSrs(activeSpec.id);
      setSrs(res.srs);
      setReport(res.coverageReport);
      setMsg(
        lang === 'vi'
          ? 'Đã duyệt & khóa bảng đối chiếu RTM (DRAFT → APPROVED).'
          : 'Approved and locked RTM traceability mapping (DRAFT → APPROVED).',
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateGapTests = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.generateSrsGapTests(activeSpec.id);
      setReport(res.coverageReport);
      if (onTestsChanged) onTestsChanged(res.testCases);
      setMsg(
        lang === 'vi'
          ? `Đã sinh bổ sung ${res.addedCount} kịch bản kiểm thử nghiệp vụ từ SRS Rule Gaps và gắn mã truy vết REQ-ID!`
          : `Synthesized ${res.addedCount} business-rule test case(s) from SRS Rule Gaps and linked REQ-ID traceability!`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = (report?.rows ?? []).filter(
    (r) => statusFilter === 'ALL' || r.status === statusFilter,
  );

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">{t.srsHeading}</h2>
            {report && (
              <span
                className={`px-2 py-0.5 text-[10px] font-bold rounded border ${
                  report.mappingStatus === 'APPROVED'
                    ? 'bg-indigo-100 text-indigo-800 border-indigo-300'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                RTM: {report.mappingStatus}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{t.srsSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleLoadTemplate('minishop')}
            className="px-2.5 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-md cursor-pointer"
          >
            {t.srsLoadMiniShopBtn}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleLoadTemplate('commerce')}
            className="px-2.5 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 rounded-md cursor-pointer"
          >
            {t.srsLoadCommerceBtn}
          </button>
          <button
            type="button"
            onClick={() => setShowEditor((v) => !v)}
            className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md cursor-pointer"
          >
            {t.srsPasteToggle}
          </button>
          <label className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md flex items-center gap-1 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>{t.srsUploadFile}</span>
            <input
              type="file"
              accept=".md,.txt,.json"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      {showEditor && (
        <form onSubmit={handleImportCustom} className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="SRS Document Title (e.g. Mini Shop V1 SRS)"
            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
          />
          <textarea
            rows={6}
            required
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={'### REQ-001: Create Order\n- **Module:** Orders\n- **Endpoint:** POST /api/v1/orders\n- **Rule:** Total amount must equal sum of item lineTotals'}
            className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded bg-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowEditor(false)}
              className="px-3 py-1 text-xs border border-slate-300 rounded bg-white cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-3 py-1 text-xs font-semibold bg-blue-600 text-white rounded cursor-pointer"
            >
              {t.srsImportBtn}
            </button>
          </div>
        </form>
      )}

      {msg && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
          {err}
        </div>
      )}

      {srs && report && (
        <div className="space-y-3">
          {/* 5 RTM KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="border border-slate-200 bg-slate-50 rounded-md p-2.5">
              <div className="text-[11px] text-slate-500 font-semibold">{t.srsKpiTotal}</div>
              <div className="text-lg font-bold text-slate-900">{report.totalRequirements}</div>
              <div className="text-[10px] text-slate-500 truncate">{srs.title}</div>
            </div>
            <div className="border border-emerald-200 bg-emerald-50/70 rounded-md p-2.5">
              <div className="text-[11px] text-emerald-800 font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t.srsKpiCovered}
              </div>
              <div className="text-lg font-bold text-emerald-900">{report.coveredCount}</div>
            </div>
            <div className="border border-amber-200 bg-amber-50/70 rounded-md p-2.5">
              <div className="text-[11px] text-amber-900 font-semibold flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                {t.srsKpiRuleGap}
              </div>
              <div className="text-lg font-bold text-amber-900">{report.ruleGapCount}</div>
            </div>
            <div className="border border-rose-200 bg-rose-50/70 rounded-md p-2.5">
              <div className="text-[11px] text-rose-800 font-semibold flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" />
                {t.srsKpiMissingApi}
              </div>
              <div className="text-lg font-bold text-rose-900">{report.missingApiCount}</div>
            </div>
            <div className="border border-indigo-200 bg-indigo-50/70 rounded-md p-2.5">
              <div className="text-[11px] text-indigo-900 font-semibold">{t.srsKpiCoverage}</div>
              <div className="text-lg font-bold text-indigo-900">{report.requirementCoveragePct}%</div>
              <div className="text-[10px] text-indigo-700">
                Swagger API Presence: {report.endpointPresencePct}%
              </div>
            </div>
          </div>

          {/* Filter Pills + Approve / Generate Gap Tests Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {(['ALL', 'COVERED', 'RULE_GAP', 'MISSING_API', 'UNMAPPED_API'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer ${
                    statusFilter === st
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {report.ruleGapCount > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleGenerateGapTests}
                  className="px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {t.srsGenGapBtn} ({report.ruleGapCount})
                </button>
              )}
              {report.mappingStatus !== 'APPROVED' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleApprove}
                  className="px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {t.srsApproveBtn}
                </button>
              )}
            </div>
          </div>

          {/* RTM Matrix Table */}
          <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-md">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-700">
                <tr>
                  <th className="p-2 font-semibold">{t.srsColReq}</th>
                  <th className="p-2 font-semibold">{t.srsColEndpoint}</th>
                  <th className="p-2 font-semibold">{t.srsColStatus}</th>
                  <th className="p-2 font-semibold">{t.srsColRules}</th>
                  <th className="p-2 font-semibold">{t.srsColTests}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row, idx) => (
                  <tr key={`${row.requirementCode || 'unmapped'}_${idx}`} className="hover:bg-slate-50">
                    <td className="p-2 align-top">
                      {row.requirementCode ? (
                        <>
                          <code className="font-bold text-indigo-800">{row.requirementCode}</code>
                          <div className="font-medium text-slate-900">{row.requirementTitle}</div>
                          <div className="text-[10px] text-slate-500">{row.module}</div>
                        </>
                      ) : (
                        <span className="text-slate-500 italic">Unmapped Swagger Endpoint</span>
                      )}
                    </td>
                    <td className="p-2 align-top font-mono text-[11px]">
                      {row.endpoints.map((ep, i) => (
                        <div key={i}>{ep}</div>
                      ))}
                      {row.operationIds[0] && (
                        <button
                          type="button"
                          onClick={() => onNavigateToStudio(row.operationIds[0])}
                          className="mt-1 text-[10px] text-blue-600 hover:underline inline-flex items-center gap-0.5 cursor-pointer font-sans"
                        >
                          <span>Studio ({row.operationIds[0]})</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                    </td>
                    <td className="p-2 align-top">
                      <span
                        className={`inline-block px-2 py-0.5 text-[10px] font-bold rounded border ${STATUS_BADGE[row.status]}`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="p-2 align-top text-[11px] max-w-md">
                      {row.missingRules.length > 0 ? (
                        <div className="text-rose-800 space-y-0.5">
                          {row.missingRules.map((mr, i) => (
                            <div key={i}>• <strong>Gap:</strong> {mr}</div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-slate-600">
                          {row.matchedRules.slice(0, 2).join('; ')}
                        </div>
                      )}
                    </td>
                    <td className="p-2 align-top font-mono text-[10px] text-slate-600">
                      {row.linkedTestStableIds.length > 0
                        ? `${row.linkedTestStableIds.length} test(s): ${row.linkedTestStableIds.slice(0, 2).join(', ')}${row.linkedTestStableIds.length > 2 ? '...' : ''}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
