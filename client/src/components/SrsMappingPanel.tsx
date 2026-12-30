import React, { useState } from 'react';
import {
  FileText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  Lock,
  ArrowRight,
  HelpCircle,
  Plus,
  Upload,
} from 'lucide-react';
import { api, type CleanSpec } from '../api';
import { readUploadedRequirementFile } from '../docxReader';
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
  NEEDS_REVIEW: 'bg-purple-100 text-purple-900 border-purple-300',
  MISSING_API: 'bg-rose-100 text-rose-800 border-rose-200',
  NOT_APPLICABLE: 'bg-slate-100 text-slate-500 border-slate-300',
  UNMAPPED_API: 'bg-slate-100 text-slate-700 border-slate-300',
};

interface Props {
  lang: Lang;
  activeSpec: CleanSpec;
  srs: SrsDocumentRecord | null;
  report: SrsCoverageReport | null;
  reusableSrs?: { id: string; title: string; count: number } | null;
  onSrsUpdated: (srs: SrsDocumentRecord, report: SrsCoverageReport) => void;
  onTestsChanged?: (tests: TestCase[]) => void;
  onNavigateToStudio: (operationId?: string) => void;
}

export function SrsMappingPanel({
  lang,
  activeSpec,
  srs,
  report,
  reusableSrs,
  onSrsUpdated,
  onTestsChanged,
  onNavigateToStudio,
}: Props) {
  const t = dict[lang];
  const [statusFilter, setStatusFilter] = useState<'ALL' | RtmCoverageStatus>('ALL');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmLowPresence, setConfirmLowPresence] = useState(false);
  const [showCompareEditor, setShowCompareEditor] = useState(!srs);
  const [compareTitle, setCompareTitle] = useState('');
  const [compareText, setCompareText] = useState('');

  // Inline 1-line Quick Business Rule Builder state
  const [ruleTargetReqId, setRuleTargetReqId] = useState<string | null>(null);
  const [ruleKind, setRuleKind] = useState<
    'SUM_EQUALS' | 'PRODUCT_EQUALS' | 'STATE_409_AFTER' | 'FIELD_GTE' | 'FIELD_EQUALS'
  >('FIELD_GTE');
  const [rulePathA, setRulePathA] = useState('$.quantity');
  const [rulePathB, setRulePathB] = useState('$.items');
  const [rulePathC, setRulePathC] = useState('$.lineTotal');
  const [ruleExpectedVal, setRuleExpectedVal] = useState('1');
  const [rulePostOpId, setRulePostOpId] = useState(activeSpec.operations[0]?.operationId || '');
  const [ruleStatus, setRuleStatus] = useState(200);

  const handleInheritV1 = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.inheritSrs(activeSpec.id);
      onSrsUpdated(res.srs, res.coverageReport);
      setMsg(
        lang === 'vi'
          ? `Đã kế thừa "${res.srs.title}" (${res.srs.requirements.length} yêu cầu) và đối chiếu lại với bản Swagger này.`
          : `Inherited "${res.srs.title}" (${res.srs.requirements.length} requirements) and re-mapped against this Swagger.`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCompareUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErr(null);
    try {
      const txt = await readUploadedRequirementFile(file);
      setCompareTitle(file.name.replace(/\.[^.]+$/, ''));
      setCompareText(txt);
      setShowCompareEditor(true);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    }
  };

  const handleSubmitCompareSrs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compareText.trim()) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.importSrs(activeSpec.id, {
        title: compareTitle.trim() || undefined,
        rawContent: compareText,
      });
      onSrsUpdated(res.srs, res.coverageReport);
      setShowCompareEditor(false);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  };

  if (!srs || !report) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-600">
            {lang === 'vi'
              ? `Nạp tài liệu SRS của "${activeSpec.title}" nếu muốn kiểm tra xem Swagger hiện tại đã code đủ API theo SRS chưa:`
              : `Attach the SRS belonging to "${activeSpec.title}" to verify whether this Swagger covers all required business APIs:`}
          </span>
          <div className="flex items-center gap-2">
            {reusableSrs && (
              <button
                type="button"
                disabled={busy}
                onClick={handleInheritV1}
                className="px-2.5 py-1 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded cursor-pointer"
              >
                {t.sdlcInheritV1Btn} ({reusableSrs.count} REQs)
              </button>
            )}
            <label className="px-2.5 py-1 text-xs font-medium border border-slate-300 hover:bg-slate-50 rounded inline-flex items-center gap-1 cursor-pointer">
              <Upload className="w-3 h-3" />
              <span>{t.srsUploadFile}</span>
              <input
                type="file"
                accept=".md,.txt,.csv,.json,.docx"
                onChange={handleCompareUpload}
                className="sr-only"
              />
            </label>
          </div>
        </div>
        <form onSubmit={handleSubmitCompareSrs} className="space-y-2">
          <textarea
            rows={4}
            required
            value={compareText}
            onChange={(e) => setCompareText(e.target.value)}
            placeholder={
              lang === 'vi'
                ? `Dán nội dung SRS của dự án "${activeSpec.title}" vào đây để đối chiếu...`
                : `Paste SRS requirements belonging to "${activeSpec.title}" to compare...`
            }
            className="w-full p-2 text-xs font-mono border border-slate-300 rounded"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded cursor-pointer"
            >
              {t.srsImportBtn}
            </button>
          </div>
        </form>
        {err && (
          <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
            {err}
          </div>
        )}
      </section>
    );
  }

  const needsReviewCount = report.needsReviewCount ?? 0;
  const notApplicableCount = report.notApplicableCount ?? 0;
  const applicableCount = report.applicableRequirements ?? report.totalRequirements - notApplicableCount;
  const presentCount = report.coveredCount + report.ruleGapCount;
  const isZeroMatchBlocked = applicableCount > 0 && presentCount === 0;
  const isLowPresence = applicableCount > 0 && presentCount > 0 && report.endpointPresencePct < 50;
  const approveDisabled =
    busy ||
    needsReviewCount > 0 ||
    isZeroMatchBlocked ||
    (isLowPresence && !confirmLowPresence);

  const handleRowEndpointChange = async (requirementId: string, rawVal: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const update =
        rawVal === '__MISSING__'
          ? { requirementId, manualStatus: 'MISSING_API' as const }
          : rawVal === '__NA__'
            ? { requirementId, manualStatus: 'NOT_APPLICABLE' as const }
            : rawVal === '__AUTO__'
              ? { requirementId, manualStatus: 'AUTO' as const }
              : { requirementId, operationIds: [rawVal] };
      const res = await api.updateSrsMappings(activeSpec.id, [update]);
      onSrsUpdated(res.srs, res.coverageReport);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddQuickRule = async (requirementId: string) => {
    setBusy(true);
    setErr(null);
    try {
      const parsedExpected =
        ruleExpectedVal === 'true'
          ? true
          : ruleExpectedVal === 'false'
            ? false
            : Number.isFinite(Number(ruleExpectedVal)) && ruleExpectedVal.trim() !== ''
              ? Number(ruleExpectedVal)
              : ruleExpectedVal;

      const quickRule =
        ruleKind === 'SUM_EQUALS'
          ? {
              kind: 'SUM_EQUALS' as const,
              targetPath: rulePathA,
              arrayPath: rulePathB,
              itemValuePath: rulePathC,
              expectedStatus: ruleStatus,
            }
          : ruleKind === 'PRODUCT_EQUALS'
            ? {
                kind: 'PRODUCT_EQUALS' as const,
                targetPath: rulePathA,
                leftPath: rulePathB,
                rightPath: rulePathC,
                expectedStatus: ruleStatus,
              }
            : ruleKind === 'STATE_409_AFTER'
              ? {
                  kind: 'STATE_409_AFTER' as const,
                  postSetupOperationId: rulePostOpId,
                  expectedStatus: 409,
                }
              : {
                  kind: ruleKind,
                  targetPath: rulePathA,
                  expectedValue: parsedExpected,
                  expectedStatus: ruleStatus,
                };

      const res = await api.updateSrsMappings(activeSpec.id, [{ requirementId, quickRule }]);
      onSrsUpdated(res.srs, res.coverageReport);
      setRuleTargetReqId(null);
      setMsg(
        lang === 'vi'
          ? 'Đã gắn quy tắc nghiệp vụ vào yêu cầu SRS. Bấm "Sinh Bù Test Cho Rule Gap" để tạo test thực thi.'
          : 'Attached business rule to requirement. Click "Generate Gap Tests" to synthesize executable tests.',
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.approveSrs(activeSpec.id, confirmLowPresence);
      onSrsUpdated(res.srs, res.coverageReport);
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
      onSrsUpdated(srs, res.coverageReport);
      if (onTestsChanged) onTestsChanged(res.testCases);
      setMsg(
        lang === 'vi'
          ? `Đã sinh bổ sung ${res.addedCount} kịch bản kiểm thử nghiệp vụ từ SRS Rule Gaps và gắn mã REQ-ID!`
          : `Synthesized ${res.addedCount} business-rule test case(s) from SRS Rule Gaps and linked REQ-ID traceability!`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = report.rows.filter((r) => statusFilter === 'ALL' || r.status === statusFilter);

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <FileText className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">{t.srsHeading}</h2>
            <span
              className={`px-2 py-0.5 text-[10px] font-bold rounded border ${
                report.mappingStatus === 'APPROVED'
                  ? 'bg-indigo-100 text-indigo-800 border-indigo-300'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              RTM: {report.mappingStatus}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{t.srsSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="px-2.5 py-1 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md inline-flex items-center gap-1 cursor-pointer">
            <Upload className="w-3 h-3" />
            <span>{lang === 'vi' ? 'Đổi File SRS' : 'Replace SRS File'}</span>
            <input
              type="file"
              accept=".md,.txt,.csv,.json,.docx"
              onChange={handleCompareUpload}
              className="sr-only"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setCompareTitle(srs.title);
              setCompareText(srs.rawContent);
              setShowCompareEditor((v) => !v);
            }}
            className="px-2.5 py-1 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md cursor-pointer"
          >
            {lang === 'vi' ? 'Sửa Văn Bản SRS' : 'Edit SRS Text'}
          </button>
        </div>
      </div>

      {showCompareEditor && (
        <form onSubmit={handleSubmitCompareSrs} className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
          <textarea
            rows={4}
            required
            value={compareText}
            onChange={(e) => setCompareText(e.target.value)}
            className="w-full p-2 text-xs font-mono border border-slate-300 rounded bg-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCompareEditor(false)}
              className="px-2.5 py-1 text-xs border border-slate-300 rounded bg-white cursor-pointer"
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

      {/* Approval Gate Warnings (0% Mismatch Block, NEEDS_REVIEW Block, <50% Partial Sprint Confirmation) */}
      {isZeroMatchBlocked && (
        <div role="alert" className="text-xs text-rose-900 bg-rose-50 border border-rose-300 rounded-md px-3 py-2 flex items-start gap-2">
          <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <strong>
              {lang === 'vi'
                ? 'Chặn duyệt RTM (0% API khớp với Swagger hiện tại): '
                : 'RTM Approval Blocked (0% endpoints match current Swagger): '}
            </strong>
            {lang === 'vi'
              ? `Tài liệu "${srs.title}" không khớp với bất kỳ API nào trong "${activeSpec.title}". Hãy kiểm tra xem bạn có nạp nhầm SRS của dự án khác hay không, hoặc chọn ánh xạ thủ công ở cột API.`
              : `"${srs.title}" matches 0 endpoints in "${activeSpec.title}". Verify you uploaded the right SRS for this API, or map endpoints manually below.`}
          </div>
        </div>
      )}

      {needsReviewCount > 0 && (
        <div className="text-xs text-purple-900 bg-purple-50 border border-purple-200 rounded-md px-3 py-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-purple-700 shrink-0" />
            <span>
              {lang === 'vi'
                ? `Còn ${needsReviewCount} yêu cầu ở trạng thái NEEDS_REVIEW (mơ hồ hoặc AI gợi ý). Vui lòng chọn xác nhận Endpoint ở cột ánh xạ trước khi khóa RTM.`
                : `${needsReviewCount} requirement(s) are in NEEDS_REVIEW. Confirm their target Swagger endpoint (or mark Missing/N/A) before approving RTM.`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('NEEDS_REVIEW')}
            className="px-2 py-0.5 text-[11px] font-semibold bg-purple-700 text-white rounded shrink-0 cursor-pointer"
          >
            {lang === 'vi' ? 'Lọc dòng cần duyệt' : 'Show Needs Review'}
          </button>
        </div>
      )}

      {isLowPresence && needsReviewCount === 0 && report.mappingStatus !== 'APPROVED' && (
        <label className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-md px-3 py-2 flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmLowPresence}
            onChange={(e) => setConfirmLowPresence(e.target.checked)}
          />
          <span>
            {lang === 'vi'
              ? `Cảnh báo độ phủ API thấp (${report.endpointPresencePct}% < 50%): Tôi xác nhận đúng cặp SRS – Swagger (Developer mới hiện thực một phần API ở Sprint này).`
              : `Low Swagger API presence (${report.endpointPresencePct}% < 50%): I confirm this SRS belongs to this Swagger (partial Sprint implementation).`}
          </span>
        </label>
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

      {/* 6 RTM KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
        <div className="border border-slate-200 bg-slate-50 rounded-md p-2.5">
          <div className="text-[11px] text-slate-500 font-semibold">{t.srsKpiTotal}</div>
          <div className="text-lg font-bold text-slate-900">
            {applicableCount}
            {notApplicableCount > 0 && (
              <span className="text-[11px] font-normal text-slate-500"> (+{notApplicableCount} N/A)</span>
            )}
          </div>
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
        <div className="border border-purple-200 bg-purple-50/70 rounded-md p-2.5">
          <div className="text-[11px] text-purple-900 font-semibold flex items-center gap-1">
            <HelpCircle className="w-3.5 h-3.5" />
            {t.srsKpiNeedsReview}
          </div>
          <div className="text-lg font-bold text-purple-900">{needsReviewCount}</div>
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
          {(
            [
              'ALL',
              'COVERED',
              'RULE_GAP',
              'NEEDS_REVIEW',
              'MISSING_API',
              'NOT_APPLICABLE',
              'UNMAPPED_API',
            ] as const
          ).map((st) => {
            const cnt =
              st === 'ALL' ? report.rows.length : report.rows.filter((r) => r.status === st).length;
            if (st !== 'ALL' && cnt === 0) return null;
            return (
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
                {st} ({cnt})
              </button>
            );
          })}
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
              disabled={approveDisabled}
              onClick={handleApprove}
              title={
                isZeroMatchBlocked
                  ? 'Blocked: 0% endpoints match'
                  : needsReviewCount > 0
                    ? 'Blocked: resolve NEEDS_REVIEW rows first'
                    : undefined
              }
              className="px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-md flex items-center gap-1.5 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              {t.srsApproveBtn}
            </button>
          )}
        </div>
      </div>

      {/* Interactive RTM Matrix Table */}
      <div className="max-h-96 overflow-y-auto border border-slate-200 rounded-md">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-slate-700 z-10">
            <tr>
              <th className="p-2 font-semibold">{t.srsColReq}</th>
              <th className="p-2 font-semibold">{t.srsColEndpoint}</th>
              <th className="p-2 font-semibold">{t.srsColStatus}</th>
              <th className="p-2 font-semibold">{t.srsColRules}</th>
              <th className="p-2 font-semibold">{t.srsColTests}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row, idx) => {
              const selectValue =
                row.status === 'NOT_APPLICABLE'
                  ? '__NA__'
                  : row.status === 'NEEDS_REVIEW'
                    ? '__REVIEW__'
                    : row.operationIds[0] || '__MISSING__';
              const isAddingRule = ruleTargetReqId === row.requirementId;

              return (
                <React.Fragment key={`${row.requirementId || row.requirementCode || 'unmapped'}_${idx}`}>
                  <tr className="hover:bg-slate-50">
                    <td className="p-2 align-top max-w-xs">
                      {row.requirementCode ? (
                        <>
                          <div className="flex items-center gap-1.5">
                            <code className="font-bold text-indigo-800">{row.requirementCode}</code>
                            {row.manualOverride && (
                              <span className="px-1 py-0.2 text-[9px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 rounded">
                                Manual
                              </span>
                            )}
                            {row.confidence && !row.manualOverride && (
                              <span className="text-[9px] text-slate-400 font-mono">
                                {row.confidence}
                              </span>
                            )}
                          </div>
                          <div className="font-medium text-slate-900 mt-0.5">{row.requirementTitle}</div>
                          <div className="text-[10px] text-slate-500">{row.module}</div>
                        </>
                      ) : (
                        <span className="text-slate-500 italic">
                          {lang === 'vi' ? 'API chưa có trong SRS' : 'Unmapped Swagger Endpoint'}
                        </span>
                      )}
                    </td>

                    <td className="p-2 align-top">
                      {row.requirementId ? (
                        <div className="space-y-1">
                          <select
                            aria-label={`Map ${row.requirementCode}`}
                            disabled={busy}
                            value={selectValue}
                            onChange={(e) => handleRowEndpointChange(row.requirementId!, e.target.value)}
                            className={`w-full max-w-[270px] px-2 py-1 text-[11px] font-mono border rounded bg-white ${
                              row.status === 'NEEDS_REVIEW'
                                ? 'border-purple-400 bg-purple-50/40'
                                : 'border-slate-300'
                            }`}
                          >
                            {row.status === 'NEEDS_REVIEW' && (
                              <option value="__REVIEW__" disabled>
                                {lang === 'vi'
                                  ? `⚠ Chọn xác nhận (${row.operationIds.join(' / ')})...`
                                  : `⚠ Confirm (${row.operationIds.join(' / ')})...`}
                              </option>
                            )}
                            <option value="__MISSING__">
                              {lang === 'vi' ? '— Chưa có API trong Swagger (MISSING) —' : '— Missing in Swagger (MISSING_API) —'}
                            </option>
                            <option value="__NA__">
                              {lang === 'vi' ? '— Không phải API / Phi chức năng (N/A) —' : '— Non-API / Non-Functional (N/A) —'}
                            </option>
                            {row.manualOverride && (
                              <option value="__AUTO__">
                                {lang === 'vi' ? '↺ Tự động suy luận lại' : '↺ Reset to Auto-Match'}
                              </option>
                            )}
                            <optgroup label="Swagger Operations">
                              {activeSpec.operations.map((op) => (
                                <option key={op.operationId} value={op.operationId}>
                                  {op.method} {op.path} ({op.operationId})
                                </option>
                              ))}
                            </optgroup>
                          </select>

                          <div className="flex items-center gap-2">
                            {row.operationIds[0] && row.status !== 'NEEDS_REVIEW' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onNavigateToStudio(row.operationIds[0])}
                                  className="text-[10px] text-blue-600 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                                >
                                  <span>Studio ({row.operationIds[0]})</span>
                                  <ArrowRight className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRuleTargetReqId(isAddingRule ? null : row.requirementId!)
                                  }
                                  className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 px-1.5 py-0.2 rounded inline-flex items-center gap-0.5 cursor-pointer"
                                >
                                  <Plus className="w-2.5 h-2.5" />
                                  <span>{lang === 'vi' ? 'Thêm Rule Kiểm Thử' : 'Add Rule Check'}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="font-mono text-[11px]">
                          {row.endpoints.join(', ')}
                          {row.operationIds[0] && (
                            <button
                              type="button"
                              onClick={() => onNavigateToStudio(row.operationIds[0])}
                              className="block mt-0.5 text-[10px] text-blue-600 hover:underline cursor-pointer font-sans"
                            >
                              Studio ({row.operationIds[0]}) →
                            </button>
                          )}
                        </div>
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
                            <div key={i}>
                              • <strong>Gap:</strong> {mr}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-slate-600">
                          {row.matchedRules.slice(0, 2).join('; ')}
                        </div>
                      )}
                    </td>

                    <td className="p-2 align-top font-mono text-[10px] text-slate-600">
                      {row.linkedTestStableIds.length > 0 && row.operationIds[0] ? (
                        <button
                          type="button"
                          onClick={() => onNavigateToStudio(row.operationIds[0])}
                          className="text-left text-blue-700 hover:underline cursor-pointer"
                        >
                          {row.linkedTestStableIds.length} test(s):{' '}
                          {row.linkedTestStableIds.slice(0, 2).join(', ')}
                          {row.linkedTestStableIds.length > 2 ? '...' : ''}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>

                  {/* 1-Line Quick Business Rule Builder */}
                  {isAddingRule && row.requirementId && (
                    <tr className="bg-amber-50/60">
                      <td colSpan={5} className="p-2.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-amber-900">
                            {lang === 'vi' ? `Gắn Rule cho ${row.requirementCode}:` : `Quick Rule for ${row.requirementCode}:`}
                          </span>
                          <select
                            value={ruleKind}
                            onChange={(e) =>
                              setRuleKind(
                                e.target.value as
                                  | 'SUM_EQUALS'
                                  | 'PRODUCT_EQUALS'
                                  | 'STATE_409_AFTER'
                                  | 'FIELD_GTE'
                                  | 'FIELD_EQUALS',
                              )
                            }
                            className="px-2 py-1 text-xs border border-amber-300 rounded bg-white"
                          >
                            <option value="FIELD_GTE">Field &gt;= Min (JSON_PATH_GTE)</option>
                            <option value="FIELD_EQUALS">Field == Value (JSON_PATH_EQUALS)</option>
                            <option value="SUM_EQUALS">Total == Sum of Array Items (SUM_EQUALS)</option>
                            <option value="PRODUCT_EQUALS">LineTotal == Qty × UnitPrice (PRODUCT_EQUALS)</option>
                            <option value="STATE_409_AFTER">HTTP 409 Lock After Step (STATE_TRANSITION)</option>
                          </select>

                          {ruleKind === 'STATE_409_AFTER' ? (
                            <select
                              value={rulePostOpId}
                              onChange={(e) => setRulePostOpId(e.target.value)}
                              className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white"
                            >
                              {activeSpec.operations.map((op) => (
                                <option key={op.operationId} value={op.operationId}>
                                  After {op.operationId} ({op.method} {op.path})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <>
                              <input
                                type="text"
                                value={rulePathA}
                                onChange={(e) => setRulePathA(e.target.value)}
                                placeholder="Target JSONPath (e.g. $.totalAmount)"
                                className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white w-40"
                              />
                              {ruleKind === 'SUM_EQUALS' || ruleKind === 'PRODUCT_EQUALS' ? (
                                <>
                                  <input
                                    type="text"
                                    value={rulePathB}
                                    onChange={(e) => setRulePathB(e.target.value)}
                                    placeholder={ruleKind === 'SUM_EQUALS' ? 'Array ($.items)' : 'Left ($.quantity)'}
                                    className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white w-36"
                                  />
                                  <input
                                    type="text"
                                    value={rulePathC}
                                    onChange={(e) => setRulePathC(e.target.value)}
                                    placeholder={ruleKind === 'SUM_EQUALS' ? 'Item ($.lineTotal)' : 'Right ($.unitPrice)'}
                                    className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white w-36"
                                  />
                                </>
                              ) : (
                                <input
                                  type="text"
                                  value={ruleExpectedVal}
                                  onChange={(e) => setRuleExpectedVal(e.target.value)}
                                  placeholder="Expected value"
                                  className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white w-28"
                                />
                              )}
                              <input
                                type="number"
                                value={ruleStatus}
                                onChange={(e) => setRuleStatus(Number(e.target.value) || 200)}
                                title="Expected HTTP Status"
                                className="px-2 py-1 text-xs font-mono border border-amber-300 rounded bg-white w-16"
                              />
                            </>
                          )}

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleAddQuickRule(row.requirementId!)}
                            className="px-2.5 py-1 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded cursor-pointer"
                          >
                            {lang === 'vi' ? 'Lưu Rule' : 'Save Rule'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRuleTargetReqId(null)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white cursor-pointer"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
