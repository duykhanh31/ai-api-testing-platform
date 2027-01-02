import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Plus,
  Download,
  Upload,
  Trash2,
  Save,
  Play,
  Layers,
  ShieldCheck,
  Lock,
  Copy,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
} from 'lucide-react';
import { api, type CleanSpec } from '../api';
import { dict, type Lang } from '../i18n';
import type {
  AssertionType,
  HttpMethod,
  IstqbCoverageReport,
  PrerequisiteRecipe,
  QaReviewFinding,
  QaReviewReport,
  TestAssertion,
  TestCase,
  TestCategory,
} from '../../../shared/types';

const CAT_BADGES: Record<TestCategory, string> = {
  POSITIVE: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  NEGATIVE: 'bg-rose-100 text-rose-800 border-rose-200',
  BOUNDARY: 'bg-amber-100 text-amber-800 border-amber-200',
  STATEFUL: 'bg-sky-100 text-sky-800 border-sky-200',
  SECURITY: 'bg-orange-100 text-orange-900 border-orange-300',
};

const ruleExamples: Partial<Record<AssertionType, string>> = {
  PATH_ID_EQUALS: '1 (last segment)',
  QUERY_LTE: 'limit',
  PRODUCT_EQUALS: '["$.price","$.units"]',
  SUM_EQUALS: '["$.items","$.amount"]',
};

const ASSERTION_TYPES: AssertionType[] = [
  'PATH_ID_EQUALS', 'QUERY_LTE', 'PRODUCT_EQUALS', 'SUM_EQUALS',
  'STATUS_CODE',
  'STATUS_IN',
  'JSON_SCHEMA',
  'JSON_PATH_EXISTS',
  'JSON_PATH_EQUALS',
  'JSON_PATH_NOT_EMPTY',
  'JSON_PATH_TYPE',
  'JSON_PATH_GT',
  'JSON_PATH_GTE',
  'RESPONSE_TIME_MS_LT',
];

const LIFECYCLE_BADGES: Record<string, string> = {
  VALIDATED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  APPROVED: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  NEEDS_UPDATE: 'bg-amber-100 text-amber-900 border-amber-300',
  DRAFT: 'bg-rose-50 text-rose-700 border-rose-200',
  DEPRECATED: 'bg-slate-200 text-slate-600 border-slate-300',
};

interface Props {
  lang: Lang;
  activeSpec: CleanSpec | null;
  testCases: TestCase[];
  initialOperationFilter?: string;
  onTestsChanged: (tests: TestCase[]) => void;
  onRecipesChanged?: (recipes: PrerequisiteRecipe[]) => void;
  onRunSubset: (testCaseIds: string[]) => void;
}

export function TestCaseStudio({
  lang,
  activeSpec,
  testCases,
  initialOperationFilter,
  onTestsChanged,
  onRecipesChanged,
  onRunSubset,
}: Props) {
  const t = dict[lang];
  const [genMode, setGenMode] = useState<'HYBRID' | 'SCHEMA_ONLY' | 'AI_ONLY'>('HYBRID');
  const [preserveExistingAi, setPreserveExistingAi] = useState<boolean>(false);
  const [includeExtendedIstqb, setIncludeExtendedIstqb] = useState<boolean>(true);
  const [opScope, setOpScope] = useState<string>('ALL');
  const [perOpCatFilter, setPerOpCatFilter] = useState<Record<string, 'ALL' | TestCategory>>({});
  const [expandedOps, setExpandedOps] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const [generating, setGenerating] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [istqbReport, setIstqbReport] = useState<IstqbCoverageReport | null>(null);
  const [seniorReview, setSeniorReview] = useState<QaReviewReport | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [fixingReview, setFixingReview] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<'FORM' | 'JSON' | 'PLAYWRIGHT'>('FORM');
  const [pwFormat, setPwFormat] = useState<'readable' | 'runner'>('readable');
  const [playwrightCode, setPlaywrightCode] = useState('');
  const [playwrightFileName, setPlaywrightFileName] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [validating, setValidating] = useState(false);

  // Form editor state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TestCategory>('POSITIVE');
  const [useRecipeSetup, setUseRecipeSetup] = useState(true);
  const [reqMethod, setReqMethod] = useState<HttpMethod>('GET');
  const [reqPath, setReqPath] = useState('');
  const [reqBodyStr, setReqBodyStr] = useState('');
  const [assertions, setAssertions] = useState<TestAssertion[]>([]);
  const [rawJsonStr, setRawJsonStr] = useState('');

  useEffect(() => {
    if (initialOperationFilter) {
      setOpScope(initialOperationFilter);
      if (initialOperationFilter !== 'ALL') {
        setExpandedOps((prev) => ({ ...prev, [initialOperationFilter]: true }));
      }
    }
  }, [initialOperationFilter]);

  useEffect(() => {
    if (!activeSpec) return;
    const initExpanded: Record<string, boolean> = {};
    for (const op of activeSpec.operations) initExpanded[op.operationId] = true;
    setExpandedOps(initExpanded);
    setSeniorReview(null);
    setOpScope((prev) =>
      prev === 'ALL' || activeSpec.operations.some((o) => o.operationId === prev) ? prev : 'ALL',
    );
  }, [activeSpec?.id]);

  useEffect(() => {
    setSeniorReview(null);
  }, [opScope, lang]);

  useEffect(() => {
    if (!activeSpec) return;
    let cancelled = false;
    api
      .getIstqbCoverage(activeSpec.id, includeExtendedIstqb, opScope === 'ALL' ? undefined : opScope)
      .then((res) => {
        if (!cancelled) setIstqbReport(res.report);
      })
      .catch(() => {
        if (!cancelled) setIstqbReport(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpec?.id, testCases.length, includeExtendedIstqb, opScope]);

  useEffect(() => {
    if (testCases.length > 0 && (!selectedId || !testCases.some((t) => t.id === selectedId))) {
      setSelectedId(testCases[0].id);
    }
  }, [testCases, selectedId]);

  const selectedTest = testCases.find((t) => t.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedTest) {
      setTitle(selectedTest.title);
      setDescription(selectedTest.description);
      setCategory(selectedTest.category);
      setUseRecipeSetup(selectedTest.useRecipeSetup);
      setReqMethod(selectedTest.request.method);
      setReqPath(selectedTest.request.path);
      setReqBodyStr(
        selectedTest.request.body !== undefined
          ? JSON.stringify(selectedTest.request.body, null, 2)
          : '',
      );
      setAssertions(selectedTest.assertions);
      setRawJsonStr(JSON.stringify(selectedTest, null, 2));
      setCopiedCode(false);
    }
  }, [selectedTest?.id, selectedTest?.updatedAt]);

  useEffect(() => {
    if (editorMode === 'PLAYWRIGHT' && selectedTest) {
      setPlaywrightCode('// Compiling Playwright API spec...');
      api
        .getPlaywrightCode(selectedTest.id, pwFormat)
        .then((res) => {
          setPlaywrightCode(res.code);
          setPlaywrightFileName(res.fileName);
        })
        .catch((err) => {
          setPlaywrightCode(`// Failed to compile Playwright code: ${err instanceof Error ? err.message : String(err)}`);
        });
    }
  }, [editorMode, pwFormat, selectedTest?.id, selectedTest?.updatedAt]);

  if (!activeSpec) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center text-sm text-slate-600">
        {t.studioNeedSpec}
      </div>
    );
  }

  const handleGenerate = async () => {
    const hasExistingAi = testCases.some((tc) => tc.source === 'AI' || tc.source === 'HYBRID');
    if (hasExistingAi && !preserveExistingAi) {
      if (!window.confirm(t.overwriteConfirm)) {
        return;
      }
    }
    setGenerating(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.generateTests(activeSpec.id, {
        mode: genMode,
        operationIds: opScope === 'ALL' ? undefined : [opScope],
        preserveExistingAi,
        includeExtendedIstqb,
      });
      onTestsChanged(res.testCases);
      if (res.recipes && onRecipesChanged) {
        onRecipesChanged(res.recipes);
      }
      const localizedGenNote =
        lang === 'vi' && res.aiNote?.startsWith('Generated & Validated via Built-in')
          ? `Đã sinh & kiểm định ${res.testCases.length} kịch bản kiểm thử bằng Engine Quy tắc Schema + Ajv (0 token).`
          : lang === 'vi' && res.aiNote
            ? res.aiNote.replace(
                /Deduplicated (\d+) duplicate AI test\(s\)\./g,
                'Đã loại bỏ $1 kịch bản AI trùng lặp.',
              )
            : res.aiNote ||
              (lang === 'vi'
                ? `Đã sinh ${res.testCases.length} kịch bản kiểm thử.`
                : `Generated ${res.testCases.length} test cases.`);
      setBanner(localizedGenNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleValidateSuite = async () => {
    setValidating(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.validateTests(activeSpec.id, true);
      onTestsChanged(res.testCases);
      setBanner(
        lang === 'vi'
          ? `Kiểm định Stage 2 (Ajv & DAG) hoàn tất: ${res.summary.validCount}/${res.summary.total} HỢP LỆ (${res.summary.invalidCount} lỗi, ${res.summary.warningCount} cảnh báo).`
          : `Stage 2 Ajv & DAG Validation complete: ${res.summary.validCount}/${res.summary.total} VALIDATED (${res.summary.invalidCount} invalid, ${res.summary.warningCount} warning).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setValidating(false);
    }
  };

  const handleApproveSuite = async () => {
    setError(null);
    setBanner(null);
    try {
      const res = await api.approveTests(activeSpec.id);
      onTestsChanged(res.testCases);
      setBanner(
        lang === 'vi'
          ? `Đã duyệt & khóa ${res.approvedCount} kịch bản kiểm thử hợp lệ (bảo vệ khỏi ghi đè khi sinh lại AI).`
          : `Approved & locked ${res.approvedCount} validated test cases (protected from AI regeneration drift).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSeniorReview = async () => {
    setReviewing(true);
    setError(null);
    try {
      const res = await api.runSeniorReview(activeSpec.id, {
        operationId: opScope === 'ALL' ? undefined : opScope,
        lang,
      });
      setSeniorReview(res.review);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewing(false);
    }
  };

  const isAutoFixableFinding = (f: QaReviewFinding): boolean =>
    f.ruleCode === 'AJV-CONTRACT-INVALID' ||
    f.ruleCode === 'ISTQB-ASSERT-SHALLOW' ||
    (f.ruleCode === 'ISTQB-DUPLICATE-CASE' && Boolean(f.testStableId)) ||
    ((f.ruleCode === 'ISTQB-OP-UNCOVERED' || f.ruleCode === 'ISTQB-OBLIGATION-GAP') && Boolean(f.operationId)) ||
    f.ruleCode === 'SRS-RULE-GAP';

  const jumpToFindingTarget = (f: QaReviewFinding) => {
    const targetTc = f.testStableId
      ? testCases.find((t) => t.stableId === f.testStableId)
      : f.operationId
        ? testCases.find((t) => t.operationId === f.operationId)
        : undefined;
    const targetOpId = targetTc?.operationId || f.operationId;
    if (targetOpId) {
      if (opScope !== 'ALL' && opScope !== targetOpId) {
        setOpScope('ALL');
      }
      setExpandedOps((prev) => ({ ...prev, [targetOpId]: true }));
      setPerOpCatFilter((prev) => ({ ...prev, [targetOpId]: 'ALL' }));
    }
    if (targetTc) {
      setSelectedId(targetTc.id);
    }
  };

  const refreshReviewAfterFix = async () => {
    const rev = await api.runSeniorReview(activeSpec.id, {
      operationId: opScope === 'ALL' ? undefined : opScope,
      lang,
    });
    setSeniorReview(rev.review);
  };

  const handleFixSingleFinding = async (f: QaReviewFinding) => {
    setFixingReview(true);
    setError(null);
    setBanner(null);
    try {
      if (f.ruleCode === 'AJV-CONTRACT-INVALID' || f.ruleCode === 'ISTQB-ASSERT-SHALLOW') {
        const res = await api.validateTests(activeSpec.id, true);
        onTestsChanged(res.testCases);
        setBanner(
          lang === 'vi'
            ? `Đã tự động kiểm định & gắn JSON Schema cho bộ test (${res.summary.validCount}/${res.summary.total} hợp lệ).`
            : `Auto-fixed Ajv & JSON Schema assertions (${res.summary.validCount}/${res.summary.total} valid).`,
        );
      } else if (f.ruleCode === 'ISTQB-DUPLICATE-CASE' && f.testStableId) {
        const dup = testCases.find((t) => t.stableId === f.testStableId);
        if (dup) {
          await api.deleteTest(dup.id);
          const list = await api.listTests(activeSpec.id);
          onTestsChanged(list.testCases);
          setBanner(
            lang === 'vi'
              ? `Đã xóa bài test trùng lặp ${f.testStableId}.`
              : `Deleted duplicate test case ${f.testStableId}.`,
          );
        }
      } else if (
        (f.ruleCode === 'ISTQB-OP-UNCOVERED' || f.ruleCode === 'ISTQB-OBLIGATION-GAP') &&
        f.operationId
      ) {
        setIncludeExtendedIstqb(true);
        const res = await api.generateTests(activeSpec.id, {
          mode: 'SCHEMA_ONLY',
          operationIds: [f.operationId],
          includeExtendedIstqb: true,
          preserveExistingAi: true,
        });
        onTestsChanged(res.testCases);
        if (res.recipes && onRecipesChanged) onRecipesChanged(res.recipes);
        setBanner(
          lang === 'vi'
            ? `Đã sinh bù kịch bản ISTQB mở rộng cho API ${f.operationId}.`
            : `Generated missing Extended ISTQB cases for ${f.operationId}.`,
        );
      } else if (f.ruleCode === 'SRS-RULE-GAP') {
        const res = await api.generateSrsGapTests(activeSpec.id);
        onTestsChanged(res.testCases);
        setBanner(
          lang === 'vi'
            ? `Đã sinh bù ${res.addedCount} kịch bản kiểm thử cho khoảng trống SRS.`
            : `Generated ${res.addedCount} SRS gap test case(s).`,
        );
      }
      await refreshReviewAfterFix();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingReview(false);
    }
  };

  const handleAutoFixAllFindings = async () => {
    if (!seniorReview) return;
    setFixingReview(true);
    setError(null);
    setBanner(null);
    try {
      const actions: string[] = [];
      const dupStableIds = Array.from(
        new Set(
          seniorReview.findings
            .filter((f) => f.ruleCode === 'ISTQB-DUPLICATE-CASE' && f.testStableId)
            .map((f) => f.testStableId!),
        ),
      );
      let deletedCount = 0;
      for (const sid of dupStableIds) {
        const dup = testCases.find((t) => t.stableId === sid);
        if (dup) {
          await api.deleteTest(dup.id);
          deletedCount += 1;
        }
      }
      if (deletedCount > 0) {
        actions.push(lang === 'vi' ? `xóa ${deletedCount} bài trùng` : `deleted ${deletedCount} duplicate(s)`);
      }

      const missingOps = Array.from(
        new Set(
          seniorReview.findings
            .filter(
              (f) =>
                (f.ruleCode === 'ISTQB-OP-UNCOVERED' || f.ruleCode === 'ISTQB-OBLIGATION-GAP') &&
                f.operationId,
            )
            .map((f) => f.operationId!),
        ),
      );
      if (missingOps.length > 0) {
        setIncludeExtendedIstqb(true);
        const genRes = await api.generateTests(activeSpec.id, {
          mode: 'SCHEMA_ONLY',
          operationIds: missingOps,
          includeExtendedIstqb: true,
          preserveExistingAi: true,
        });
        if (genRes.recipes && onRecipesChanged) onRecipesChanged(genRes.recipes);
        actions.push(
          lang === 'vi'
            ? `sinh bù ISTQB cho ${missingOps.length} API`
            : `filled ISTQB gaps for ${missingOps.length} operation(s)`,
        );
      }

      if (seniorReview.findings.some((f) => f.ruleCode === 'SRS-RULE-GAP')) {
        const gapRes = await api.generateSrsGapTests(activeSpec.id);
        actions.push(
          lang === 'vi' ? `sinh bù ${gapRes.addedCount} test SRS` : `added ${gapRes.addedCount} SRS gap test(s)`,
        );
      }

      const needsValidate = seniorReview.findings.some(
        (f) => f.ruleCode === 'AJV-CONTRACT-INVALID' || f.ruleCode === 'ISTQB-ASSERT-SHALLOW',
      );
      if (needsValidate || missingOps.length > 0) {
        const valRes = await api.validateTests(activeSpec.id, true);
        onTestsChanged(valRes.testCases);
        actions.push(
          lang === 'vi'
            ? `kiểm định Ajv (${valRes.summary.validCount}/${valRes.summary.total} hợp lệ)`
            : `Ajv validated (${valRes.summary.validCount}/${valRes.summary.total})`,
        );
      } else {
        const latest = await api.listTests(activeSpec.id);
        onTestsChanged(latest.testCases);
      }

      await refreshReviewAfterFix();
      if (actions.length > 0) {
        setBanner(
          lang === 'vi'
            ? `Đã tự động khắc phục: ${actions.join(', ')} và chấm lại QA Senior Review.`
            : `Auto-fixed: ${actions.join(', ')} and re-ran QA Senior Review.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingReview(false);
    }
  };

  const handleCopyPlaywrightCode = async () => {
    try {
      await navigator.clipboard.writeText(playwrightCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleCreateManual = async () => {
    setError(null);
    const op =
      activeSpec.operations.find((o) => o.operationId === opScope) || activeSpec.operations[0];
    try {
      const res = await api.createTest(activeSpec.id, {
        operationId: op?.operationId || 'customOp',
        title: `Manual Test — ${op?.summary || 'Endpoint'}`,
        description: 'Custom manually authored contract test case.',
        category: 'POSITIVE',
        useRecipeSetup: true,
        request: {
          method: op?.method || 'GET',
          path: (op?.path || '/').replace(/\{([^}]+)\}/g, '{{$1}}'),
        },
        assertions: [
          {
            id: `asrt_${Date.now()}`,
            type: 'STATUS_CODE',
            expected: op?.responseStatuses.includes('201') ? 201 : 200,
            description: 'Expected success HTTP status',
          },
        ],
      });
      const next = [...testCases, res.testCase];
      onTestsChanged(next);
      setSelectedId(res.testCase.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleEnabled = async (tc: TestCase) => {
    const res = await api.updateTest(tc.id, { enabled: !tc.enabled });
    onTestsChanged(testCases.map((item) => (item.id === tc.id ? res.testCase : item)));
  };

  const handleDeleteTest = async (id: string) => {
    await api.deleteTest(id);
    onTestsChanged(testCases.filter((t) => t.id !== id));
  };

  const handleSaveForm = async () => {
    if (!selectedTest) return;
    setError(null);
    setBanner(null);
    try {
      let parsedBody: unknown = undefined;
      if (reqBodyStr.trim()) {
        parsedBody = JSON.parse(reqBodyStr);
      }
      const res = await api.updateTest(selectedTest.id, {
        title,
        description,
        category,
        useRecipeSetup,
        request: {
          ...selectedTest.request,
          method: reqMethod,
          path: reqPath,
          body: parsedBody,
        },
        assertions,
      });
      onTestsChanged(testCases.map((t) => (t.id === selectedTest.id ? res.testCase : t)));
      setBanner(`Saved changes to ${res.testCase.stableId} and recomputed 3-Zone Dependency Footprint.`);
    } catch (err) {
      setError(`Failed to save test case: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveRawJson = async () => {
    if (!selectedTest) return;
    setError(null);
    setBanner(null);
    try {
      const parsed = JSON.parse(rawJsonStr) as Partial<TestCase>;
      const res = await api.updateTest(selectedTest.id, parsed);
      onTestsChanged(testCases.map((t) => (t.id === selectedTest.id ? res.testCase : t)));
      setBanner(`Saved raw JSON for ${res.testCase.stableId}.`);
    } catch (err) {
      setError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const raw = JSON.parse(await file.text()) as { testCases?: TestCase[] } | TestCase[];
      const incoming = Array.isArray(raw) ? raw : raw.testCases || [];
      const res = await api.importTestsJson(activeSpec.id, incoming);
      onTestsChanged(res.testCases);
      setBanner(`Merged ${res.importedCount} test cases by stableId.`);
    } catch (err) {
      setError(`JSON import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const filteredTests = testCases.filter((tc) => {
    if (opScope !== 'ALL' && tc.operationId !== opScope) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      tc.stableId.toLowerCase().includes(q) ||
      tc.title.toLowerCase().includes(q) ||
      tc.operationId.toLowerCase().includes(q) ||
      (tc.requirementIds ?? []).some((r) => r.toLowerCase().includes(q))
    );
  });

  const updateAssertion = (idx: number, patch: Partial<TestAssertion>) => {
    setAssertions((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  };

  return (
    <div className="space-y-4">
      {/* Studio Action Toolbar */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Target operation scope"
              value={opScope}
              onChange={(e) => setOpScope(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-md bg-white"
            >
              <option value="ALL">{t.allOperations} ({activeSpec.operations.length})</option>
              {activeSpec.operations.map((op) => (
                <option key={op.operationId} value={op.operationId}>
                  {op.method} {op.path} ({op.operationId})
                </option>
              ))}
            </select>

            <select
              aria-label="Generation engine mode"
              value={genMode}
              onChange={(e) => setGenMode(e.target.value as typeof genMode)}
              className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-md bg-white"
            >
              <option value="HYBRID">{t.modeHybrid}</option>
              <option value="SCHEMA_ONLY">{t.modeSchema}</option>
              <option value="AI_ONLY">{t.modeAi}</option>
            </select>

            {genMode !== 'AI_ONLY' && (
              <label className="inline-flex items-center gap-1.5 px-2 py-1 text-xs text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-md cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeExtendedIstqb}
                  onChange={(e) => setIncludeExtendedIstqb(e.target.checked)}
                  className="rounded border-indigo-300"
                />
                <span className="font-medium">{t.extendedIstqbLabel}</span>
              </label>
            )}

            {genMode !== 'SCHEMA_ONLY' && (
              <label className="inline-flex items-center gap-1.5 px-2 py-1 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={preserveExistingAi}
                  onChange={(e) => setPreserveExistingAi(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>{t.keepAiTestsLabel}</span>
              </label>
            )}

            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {generating ? t.generatingBtn : t.generateBtn}
            </button>

            <button
              type="button"
              disabled={validating || testCases.length === 0}
              onClick={handleValidateSuite}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {t.validateSuiteBtn}
            </button>

            <button
              type="button"
              disabled={testCases.length === 0}
              onClick={handleApproveSuite}
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              {t.approveSuiteBtn}
            </button>

            <button
              type="button"
              disabled={reviewing || testCases.length === 0}
              onClick={handleSeniorReview}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1 cursor-pointer"
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              {reviewing ? t.reviewingBtn : t.seniorReviewBtn}
            </button>

            <button
              type="button"
              onClick={handleCreateManual}
              className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-md flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.newTestBtn}
            </button>
          </div>

          {/* Git Collaboration & Playwright Project Export */}
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`/api/specs/${activeSpec.id}/playwright/export`}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {t.exportPlaywrightZip}
            </a>
            <a
              href={`/api/specs/${activeSpec.id}/tests/export`}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {t.exportSuiteJson}
            </a>
            <label className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{t.importSuiteJson}</span>
              <input
                type="file"
                accept=".json"
                onChange={handleImportJsonFile}
                className="sr-only"
              />
            </label>
          </div>
        </div>

        {banner && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
            {banner}
          </div>
        )}
        {error && (
          <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
            {error}
          </div>
        )}

        {istqbReport && testCases.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 border border-slate-200 rounded px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-slate-800">
                ISTQB Obligation Coverage{opScope !== 'ALL' ? ` (${opScope})` : ''}: {istqbReport.totalCovered}/{istqbReport.totalApplicable} ({istqbReport.overallCoveragePct}%)
              </span>
              <span className="text-slate-500">•</span>
              {(['EP', 'BVA', 'DECISION_TABLE', 'STATE_TRANSITION', 'ERROR_GUESSING'] as const).map((tk) => (
                <span key={tk} className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-700">
                  {tk}: <strong>{istqbReport.techniqueTotals[tk]}</strong>
                </span>
              ))}
            </div>
          </div>
        )}

        {seniorReview && (
          <div className="bg-amber-50/70 border border-amber-200 rounded-md p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-amber-950 flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-amber-700" />
                <span>
                  SKILL: {seniorReview.skillRoleUsed}
                  {opScope !== 'ALL' ? ` (${opScope})` : ''} • Quality Score: {seniorReview.scorePct}/100
                </span>
                <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-100 border border-amber-300">
                  {seniorReview.usedAi
                    ? lang === 'vi'
                      ? 'AI + Quy tắc ISTQB'
                      : 'AI + Rule Rubric'
                    : lang === 'vi'
                      ? 'Quy tắc ISTQB'
                      : 'Deterministic Rubric'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {seniorReview.findings.some(isAutoFixableFinding) && (
                  <button
                    type="button"
                    disabled={fixingReview || reviewing}
                    onClick={handleAutoFixAllFindings}
                    className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    {fixingReview
                      ? lang === 'vi'
                        ? 'Đang tự khắc phục...'
                        : 'Auto-fixing...'
                      : lang === 'vi'
                        ? 'Tự Động Khắc Phục Tất Cả'
                        : 'Auto-Fix All Actionable'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSeniorReview(null)}
                  className="text-[11px] text-slate-600 hover:underline cursor-pointer"
                >
                  {lang === 'vi' ? 'Đóng' : 'Dismiss'}
                </button>
              </div>
            </div>
            <p className="text-slate-800">{seniorReview.summary}</p>
            {seniorReview.findings.length > 0 && (
              <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                {seniorReview.findings.map((f, idx) => {
                  const fixLabel =
                    f.ruleCode === 'AJV-CONTRACT-INVALID' || f.ruleCode === 'ISTQB-ASSERT-SHALLOW'
                      ? lang === 'vi'
                        ? 'Tự sửa Ajv & Gắn Schema'
                        : 'Auto-Fix Ajv & Schema'
                      : f.ruleCode === 'ISTQB-DUPLICATE-CASE' && f.testStableId
                        ? lang === 'vi'
                          ? 'Xóa bài trùng'
                          : 'Delete Duplicate'
                        : (f.ruleCode === 'ISTQB-OP-UNCOVERED' || f.ruleCode === 'ISTQB-OBLIGATION-GAP') && f.operationId
                          ? lang === 'vi'
                            ? 'Sinh bù ISTQB'
                            : 'Fill ISTQB Gaps'
                          : f.ruleCode === 'SRS-RULE-GAP'
                            ? lang === 'vi'
                              ? 'Sinh bù Test SRS'
                              : 'Fill SRS Gap Tests'
                            : null;
                  const canJump = Boolean(f.testStableId || f.operationId);

                  return (
                    <li
                      key={idx}
                      className="bg-white border border-amber-200 rounded px-2.5 py-2 text-[11px] flex flex-wrap items-start justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <span className={`font-bold mr-1.5 ${f.severity === 'HIGH' ? 'text-rose-700' : f.severity === 'LOW' ? 'text-sky-700' : 'text-amber-800'}`}>
                          [{f.severity} · {f.ruleCode}]
                        </span>
                        <span className="text-slate-800">{f.message}</span>
                        <div className="text-slate-500 mt-0.5">→ {f.suggestion}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {fixLabel && (
                          <button
                            type="button"
                            disabled={fixingReview || reviewing}
                            onClick={() => handleFixSingleFinding(f)}
                            className={`px-2 py-1 text-[10px] font-semibold rounded border cursor-pointer disabled:opacity-50 ${
                              f.ruleCode === 'ISTQB-DUPLICATE-CASE'
                                ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            }`}
                          >
                            {fixLabel}
                          </button>
                        )}
                        {canJump && (
                          <button
                            type="button"
                            onClick={() => jumpToFindingTarget(f)}
                            className="px-2 py-1 text-[10px] font-medium bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded cursor-pointer"
                          >
                            {lang === 'vi' ? 'Mở bài test' : 'Open Test'}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      {testCases.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <Sparkles className="w-9 h-9 text-slate-400 mx-auto mb-2" />
          <h3 className="text-sm font-semibold text-slate-900">{t.noTestsTitle}</h3>
          <p className="text-xs text-slate-500 mt-1">{t.noTestsDesc}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Test Catalog */}
          <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
            <div className="p-3 border-b border-slate-200 bg-slate-50 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  {t.testCatalog} ({filteredTests.length}/{testCases.length})
                </span>
                {filteredTests.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onRunSubset(filteredTests.map((t) => t.id))}
                    className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    {t.runShown} ({filteredTests.length})
                  </button>
                )}
              </div>

              <input
                type="search"
                aria-label="Search test cases"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.searchTestsPlaceholder}
                className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white"
              />

              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                <span>
                  {lang === 'vi'
                    ? 'Bấm mở từng API để lọc theo loại test case bên trong:'
                    : 'Expand each API to filter by test category inside:'}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const all: Record<string, boolean> = {};
                      for (const o of activeSpec.operations) all[o.operationId] = true;
                      for (const tc of testCases) all[tc.operationId] = true;
                      setExpandedOps(all);
                    }}
                    className="text-blue-700 hover:underline cursor-pointer font-medium"
                  >
                    {t.expandAllApis}
                  </button>
                  <span className="text-slate-300">|</span>
                  <button
                    type="button"
                    onClick={() => {
                      const allClosed: Record<string, boolean> = {};
                      for (const o of activeSpec.operations) allClosed[o.operationId] = false;
                      for (const tc of testCases) allClosed[tc.operationId] = false;
                      setExpandedOps(allClosed);
                    }}
                    className="text-slate-600 hover:underline cursor-pointer font-medium"
                  >
                    {t.collapseAllApis}
                  </button>
                </div>
              </div>
            </div>

            {/* Grouped by API Operation Accordion with Single-Tier Per-API Category Filters */}
            <div className="divide-y divide-slate-200 max-h-[680px] overflow-y-auto">
              {[
                ...activeSpec.operations,
                ...Array.from(
                  new Set(
                    filteredTests
                      .map((tc) => tc.operationId)
                      .filter((opId) => !activeSpec.operations.some((o) => o.operationId === opId)),
                  ),
                ).map((customOpId) => ({
                  operationId: customOpId,
                  method: 'CUSTOM' as const,
                  path: customOpId,
                })),
              ]
                .filter((op) => opScope === 'ALL' || op.operationId === opScope)
                .map((op) => {
                  const opAllFiltered = filteredTests.filter((tc) => tc.operationId === op.operationId);
                  if (opAllFiltered.length === 0 && (search.trim() || op.method === 'CUSTOM')) return null;
                  const rawLocalCat = perOpCatFilter[op.operationId] ?? 'ALL';
                  const localCat =
                    rawLocalCat === 'ALL' || opAllFiltered.some((tc) => tc.category === rawLocalCat)
                      ? rawLocalCat
                      : 'ALL';
                  const opShownTests =
                    localCat === 'ALL'
                      ? opAllFiltered
                      : opAllFiltered.filter((tc) => tc.category === localCat);
                  const isOpen = expandedOps[op.operationId] !== false;
                  const opCov = istqbReport?.operations.find((o) => o.operationId === op.operationId);
                  const linkedReqs = Array.from(
                    new Set(opAllFiltered.flatMap((tc) => tc.requirementIds ?? [])),
                  );
                  const catSummary = (
                    [
                      ['POS', 'POSITIVE'],
                      ['NEG', 'NEGATIVE'],
                      ['BND', 'BOUNDARY'],
                      ['STF', 'STATEFUL'],
                      ['SEC', 'SECURITY'],
                    ] as const
                  )
                    .map(([short, full]) => ({
                      short,
                      cnt: opAllFiltered.filter((tc) => tc.category === full).length,
                    }))
                    .filter((x) => x.cnt > 0);

                  return (
                    <div key={op.operationId} className="bg-white">
                      <div className="px-3 py-2 bg-slate-50/90 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedOps((prev) => ({ ...prev, [op.operationId]: !isOpen }))
                          }
                          className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                        >
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          <span className="px-1.5 py-0.5 text-[10px] font-bold font-mono rounded bg-slate-800 text-white shrink-0">
                            {op.method}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-mono font-semibold text-slate-900 truncate">
                                {op.path}
                              </span>
                              <span className="text-[11px] text-slate-500 shrink-0">
                                ({opAllFiltered.length})
                              </span>
                            </div>
                            {catSummary.length > 0 && (
                              <div className="text-[9px] font-mono text-slate-500 truncate">
                                {catSummary.map((c) => `${c.short} ${c.cnt}`).join(' · ')}
                                {linkedReqs.length > 0 ? ` · ${linkedReqs.length} REQ` : ''}
                              </div>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {opCov && (
                            <span
                              title={`ISTQB Rules Covered: ${opCov.totalCovered}/${opCov.totalApplicable}`}
                              className={`px-1.5 py-0.5 text-[10px] font-bold rounded border ${
                                opCov.coveragePct >= 100
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              }`}
                            >
                              ISTQB {opCov.totalCovered}/{opCov.totalApplicable}
                            </span>
                          )}
                          {opAllFiltered.length > 0 && (
                            <>
                              <a
                                href={`/api/specs/${activeSpec.id}/operations/${encodeURIComponent(op.operationId)}/playwright?download=1`}
                                title={t.downloadApiSpec}
                                className="px-1.5 py-0.5 text-[10px] font-mono bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded flex items-center gap-0.5"
                              >
                                <Download className="w-2.5 h-2.5" />
                                .spec
                              </a>
                              <a
                                href={`/api/specs/${activeSpec.id}/playwright/export?operationId=${encodeURIComponent(op.operationId)}`}
                                title={t.downloadApiZip}
                                className="px-1.5 py-0.5 text-[10px] font-mono bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded flex items-center gap-0.5"
                              >
                                <Download className="w-2.5 h-2.5" />
                                .zip
                              </a>
                            </>
                          )}
                          {opShownTests.length > 0 && (
                            <button
                              type="button"
                              title={`Run ${op.operationId} (${opShownTests.length})`}
                              onClick={() => onRunSubset(opShownTests.map((tc) => tc.id))}
                              className="p-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer"
                            >
                              <Play className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div>
                          {/* Per-API Category Filter Bar */}
                          <div className="px-3 py-1.5 bg-slate-50/40 border-t border-b border-slate-100 flex flex-wrap gap-1">
                            {(['ALL', 'POSITIVE', 'NEGATIVE', 'BOUNDARY', 'STATEFUL', 'SECURITY'] as const).map(
                              (cat) => {
                                const cnt =
                                  cat === 'ALL'
                                    ? opAllFiltered.length
                                    : opAllFiltered.filter((tc) => tc.category === cat).length;
                                if (cat !== 'ALL' && cnt === 0) return null;
                                const active = localCat === cat;
                                return (
                                  <button
                                    key={cat}
                                    type="button"
                                    onClick={() =>
                                      setPerOpCatFilter((prev) => ({ ...prev, [op.operationId]: cat }))
                                    }
                                    className={`px-1.5 py-0.5 text-[10px] font-semibold rounded cursor-pointer ${
                                      active
                                        ? 'bg-blue-600 text-white'
                                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                                    }`}
                                  >
                                    {cat} ({cnt})
                                  </button>
                                );
                              },
                            )}
                          </div>

                          <ul role="list" className="divide-y divide-slate-100">
                            {opShownTests.map((tc) => {
                              const isSelected = tc.id === selectedId;
                              return (
                                <li
                                  key={tc.id}
                                  className={`px-3 py-2 flex items-start gap-2.5 ${
                                    isSelected ? 'bg-blue-50/80 border-l-4 border-blue-600' : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    aria-label={`Enable ${tc.stableId}`}
                                    checked={tc.enabled}
                                    onChange={() => handleToggleEnabled(tc)}
                                    className="mt-1 cursor-pointer"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setSelectedId(tc.id)}
                                    className="flex-1 text-left min-w-0 cursor-pointer"
                                  >
                                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                      <code className="text-[11px] font-bold text-blue-800">{tc.stableId}</code>
                                      <div className="flex items-center gap-1 flex-wrap">
                                        {tc.istqbTechnique && (
                                          <span className="px-1 py-0.5 text-[9px] font-mono font-bold rounded bg-slate-100 text-slate-700 border border-slate-200">
                                            {tc.istqbTechnique}
                                          </span>
                                        )}
                                        {tc.requirementIds?.map((reqCode) => (
                                          <span
                                            key={reqCode}
                                            className="px-1 py-0.5 text-[9px] font-mono font-bold rounded bg-indigo-50 text-indigo-800 border border-indigo-200"
                                          >
                                            {reqCode}
                                          </span>
                                        ))}
                                        <span
                                          className={`px-1.5 py-0.5 text-[9px] font-bold rounded border ${
                                            LIFECYCLE_BADGES[tc.lifecycleStatus || 'VALIDATED'] || LIFECYCLE_BADGES.VALIDATED
                                          }`}
                                        >
                                          {tc.validation && !tc.validation.valid
                                            ? 'INVALID'
                                            : tc.lifecycleStatus || 'VALIDATED'}
                                        </span>
                                        <span
                                          className={`px-1.5 py-0.5 text-[10px] font-bold rounded border ${CAT_BADGES[tc.category]}`}
                                        >
                                          {tc.category}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="text-xs font-medium text-slate-900 mt-0.5 truncate">
                                      {tc.title}
                                    </div>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </aside>

          {/* Right Visual Form + Raw JSON Editor */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-4 space-y-4">
            {selectedTest && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <code className="text-xs font-bold bg-slate-100 px-2 py-0.5 rounded text-slate-900">
                        {selectedTest.stableId}
                      </code>
                      <span className="text-xs font-mono text-slate-500">
                        Source: {selectedTest.source} • Variant: {selectedTest.variant === 'V2_ADJUSTED' ? t.adaptedTest : t.originalTest}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded border border-slate-200 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setEditorMode('FORM')}
                        className={`px-2.5 py-1 rounded cursor-pointer ${
                          editorMode === 'FORM' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                        }`}
                      >
                        {t.visualForm}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditorMode('JSON')}
                        className={`px-2.5 py-1 rounded cursor-pointer ${
                          editorMode === 'JSON' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                        }`}
                      >
                        {t.rawJsonEditor}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditorMode('PLAYWRIGHT')}
                        className={`px-2.5 py-1 rounded cursor-pointer ${
                          editorMode === 'PLAYWRIGHT' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                        }`}
                      >
                        {t.playwrightCodeTab}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onRunSubset([selectedTest.id])}
                      className="px-2.5 py-1 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {t.runTestBtn}
                    </button>

                    <button
                      type="button"
                      aria-label="Delete test case"
                      onClick={() => handleDeleteTest(selectedTest.id)}
                      className="p-1.5 text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Stage 2 Validation Report Banner */}
                {selectedTest.validation && selectedTest.validation.issues.length > 0 && (
                  <div
                    className={`rounded-md border px-3 py-2 text-xs space-y-1 ${
                      selectedTest.validation.valid
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-rose-50 border-rose-200 text-rose-900'
                    }`}
                  >
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Stage 2 Contract Gate ({selectedTest.validation.status})</span>
                    </div>
                    <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                      {selectedTest.validation.issues.map((iss, i) => (
                        <li key={i}>
                          <code>[{iss.code}]</code> {iss.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {editorMode === 'PLAYWRIGHT' ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <code className="text-slate-600 font-mono">{playwrightFileName || `${selectedTest.operationId}.spec.ts`}</code>
                        <select
                          aria-label="Playwright export script mode"
                          value={pwFormat}
                          onChange={(e) => setPwFormat(e.target.value as 'readable' | 'runner')}
                          className="px-2 py-1 text-[11px] border border-slate-300 rounded bg-white"
                        >
                          <option value="readable">{t.scriptModeReadable}</option>
                          <option value="runner">{t.scriptModeRunner}</option>
                        </select>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleCopyPlaywrightCode}
                          className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium rounded flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          {copiedCode ? t.copiedCodeBtn : t.copyCodeBtn}
                        </button>
                        <a
                          href={`/api/tests/${selectedTest.id}/playwright?format=${pwFormat}&download=1`}
                          className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {t.downloadTestSpec}
                        </a>
                        <a
                          href={`/api/specs/${activeSpec.id}/operations/${encodeURIComponent(selectedTest.operationId)}/playwright?download=1`}
                          className="px-2.5 py-1 bg-slate-800 hover:bg-slate-900 text-white font-semibold rounded flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {t.downloadApiSpec}
                        </a>
                        <a
                          href={`/api/specs/${activeSpec.id}/playwright/export?operationId=${encodeURIComponent(selectedTest.operationId)}`}
                          className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium rounded flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {t.downloadApiZip}
                        </a>
                      </div>
                    </div>
                    <pre className="w-full p-3.5 text-[11px] font-mono bg-slate-950 text-emerald-200 rounded-md overflow-x-auto max-h-[540px] leading-relaxed">
                      {playwrightCode}
                    </pre>
                  </div>
                ) : editorMode === 'JSON' ? (
                  <div className="space-y-3">
                    <textarea
                      rows={22}
                      aria-label="Test Case Raw JSON"
                      value={rawJsonStr}
                      onChange={(e) => setRawJsonStr(e.target.value)}
                      className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md"
                    />
                    <button
                      type="button"
                      onClick={handleSaveRawJson}
                      className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {t.saveRawJson}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                      <div className="md:col-span-8">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          {t.testTitleLabel}
                        </label>
                        <input
                          type="text"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
                        />
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          {t.categoryLabel}
                        </label>
                        <select
                          value={category}
                          onChange={(e) => setCategory(e.target.value as TestCategory)}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                        >
                          <option value="POSITIVE">POSITIVE</option>
                          <option value="NEGATIVE">NEGATIVE</option>
                          <option value="BOUNDARY">BOUNDARY</option>
                          <option value="STATEFUL">STATEFUL</option>
                          <option value="SECURITY">SECURITY</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        {t.intentDescLabel}
                      </label>
                      <input
                        type="text"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
                      />
                    </div>

                    <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded px-3 py-2">
                      <input
                        id="use-recipe"
                        type="checkbox"
                        checked={useRecipeSetup}
                        onChange={(e) => setUseRecipeSetup(e.target.checked)}
                      />
                      <label htmlFor="use-recipe" className="text-xs text-slate-700">
                        {t.inheritRecipeLabel} ({selectedTest.setupSteps.length})
                      </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          {t.httpMethodLabel}
                        </label>
                        <select
                          value={reqMethod}
                          onChange={(e) => setReqMethod(e.target.value as HttpMethod)}
                          className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white"
                        >
                          {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-9">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          {t.templatedPathLabel} (<code>{'{{customerId}}'}</code>, <code>{'{{$randomUuid}}'}</code>)
                        </label>
                        <input
                          type="text"
                          value={reqPath}
                          onChange={(e) => setReqPath(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        {t.requestBodyLabel}
                      </label>
                      <textarea
                        rows={4}
                        value={reqBodyStr}
                        onChange={(e) => setReqBodyStr(e.target.value)}
                        placeholder='{ "quantity": 2 }'
                        className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded"
                      />
                    </div>

                    {/* Assertions Editor */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                          {t.assertionsHeading} ({assertions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAssertions((prev) => [
                              ...prev,
                              {
                                id: `asrt_${Date.now()}`,
                                type: 'JSON_PATH_EXISTS',
                                target: '$.id',
                                description: 'Field exists',
                              },
                            ])
                          }
                          className="text-xs text-blue-600 hover:underline font-medium cursor-pointer"
                        >
                          {t.addAssertion}
                        </button>
                      </div>

                      {assertions.map((a, idx) => (
                        <div
                          key={a.id}
                          className="grid grid-cols-1 md:grid-cols-12 gap-1.5 items-center bg-slate-50 border border-slate-200 rounded p-2"
                        >
                          <select
                            aria-label="Assertion type"
                            value={a.type}
                            onChange={(e) => updateAssertion(idx, { type: e.target.value as AssertionType, expected: undefined, description: e.target.value })}
                            className="md:col-span-4 px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white"
                          >
                            {ASSERTION_TYPES.map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                          <input
                            type="text"
                            placeholder="JSONPath (e.g. $.status)"
                            value={a.target ?? ''}
                            onChange={(e) => updateAssertion(idx, { target: e.target.value || undefined })}
                            className="md:col-span-3 px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white"
                          />
                          <input
                            type="text"
                            placeholder={ruleExamples[a.type] ?? 'Expected value'}
                            value={
                              typeof a.expected === 'object'
                                ? JSON.stringify(a.expected)
                                : String(a.expected ?? '')
                            }
                            onChange={(e) => {
                              const raw = e.target.value;
                              let parsed: unknown = raw;
                              if (/^-?\d+(\.\d+)?$/.test(raw)) parsed = Number(raw);
                              else if (raw.startsWith('[') || raw.startsWith('{')) {
                                try {
                                  parsed = JSON.parse(raw);
                                } catch {
                                  parsed = raw;
                                }
                              }
                              updateAssertion(idx, { expected: parsed });
                            }}
                            className="md:col-span-4 px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white"
                          />
                          <button
                            type="button"
                            aria-label="Remove assertion"
                            onClick={() => setAssertions((prev) => prev.filter((_, i) => i !== idx))}
                            className="md:col-span-1 text-rose-600 hover:bg-rose-100 p-1 rounded flex justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* 3-Zone Dependency Footprint Inspector */}
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                        <Layers className="w-3.5 h-3.5 text-blue-600" />
                        <span>{t.footprintHeading}</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-700 space-y-1">
                        <div>
                          <strong className="text-blue-800">{t.fpTarget}</strong>{' '}
                          {selectedTest.dependencyFootprint.targetTouchpoints.operationId} • fields=[
                          {selectedTest.dependencyFootprint.targetTouchpoints.sentFields.join(', ')}] • asserted=[
                          {(selectedTest.dependencyFootprint.targetTouchpoints.assertedResponseFields || []).join(', ')}]
                        </div>
                        <div>
                          <strong className="text-amber-800">{t.fpSetup}</strong>{' '}
                          {selectedTest.dependencyFootprint.setupTouchpoints.length === 0
                            ? 'none'
                            : selectedTest.dependencyFootprint.setupTouchpoints
                                .map((s) => `${s.operationId}(${s.sentFields.join(',')})`)
                                .join(' -> ')}
                        </div>
                        <div>
                          <strong className="text-slate-600">{t.fpTeardown}</strong>{' '}
                          {selectedTest.dependencyFootprint.teardownTouchpoints.length === 0
                            ? 'none'
                            : selectedTest.dependencyFootprint.teardownTouchpoints
                                .map((s) => s.operationId)
                                .join(', ')}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveForm}
                      className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {t.saveTestCase}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
