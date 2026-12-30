import React, { useState, useEffect } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Play,
  Upload,
  Link2,
  Save,
  Sparkles,
  FileCode2,
  FileText,
  Download,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api, type CleanSpec } from '../api';
import { readUploadedRequirementFile } from '../docxReader';
import { dict, type Lang } from '../i18n';
import type {
  FieldConstraint,
  ParsedOperation,
  PrerequisiteRecipe,
  SrsCoverageReport,
  SrsDocumentRecord,
  TestCase,
} from '../../../shared/types';
import { SrsMappingPanel, SRS_DOWNLOAD_EXAMPLES } from './SrsMappingPanel';

const METHOD_COLORS: Record<string, string> = {
  GET: 'bg-blue-100 text-blue-800 border-blue-200',
  POST: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  PUT: 'bg-amber-100 text-amber-800 border-amber-200',
  PATCH: 'bg-orange-100 text-orange-800 border-orange-200',
  DELETE: 'bg-rose-100 text-rose-800 border-rose-200',
};

interface Props {
  lang: Lang;
  activeSpec: CleanSpec | null;
  recipes: PrerequisiteRecipe[];
  testCasesCount?: number;
  urlInput: string;
  onUrlInputChange: (val: string) => void;
  onSpecImported: (spec: CleanSpec, recipes: PrerequisiteRecipe[]) => void;
  onSpecUpdated: (spec: CleanSpec) => void;
  onRecipeUpdated: (recipe: PrerequisiteRecipe) => void;
  onTestsChanged?: (tests: TestCase[]) => void;
  onNavigateToStudio: (operationId?: string) => void;
}

export function ApiExplorer({
  lang,
  activeSpec,
  recipes,
  testCasesCount = 0,
  urlInput,
  onUrlInputChange,
  onSpecImported,
  onSpecUpdated,
  onRecipeUpdated,
  onTestsChanged,
  onNavigateToStudio,
}: Props) {
  const t = dict[lang];
  const [importMode, setImportMode] = useState<'KEEP_CURRENT' | 'URL' | 'RAW'>(
    activeSpec ? 'KEEP_CURRENT' : 'URL',
  );
  const [rawInput, setRawInput] = useState('');
  const [versionLabel, setVersionLabel] = useState('');
  const [baseUrlOverride, setBaseUrlOverride] = useState('');

  // Unified SDLC Step 1 (BA SRS / Requirement) state
  const [srsTitleInput, setSrsTitleInput] = useState('');
  const [srsRawInput, setSrsRawInput] = useState('');
  const [srsDoc, setSrsDoc] = useState<SrsDocumentRecord | null>(null);
  const [srsReport, setSrsReport] = useState<SrsCoverageReport | null>(null);
  const [reusableSrs, setReusableSrs] = useState<{ id: string; title: string; count: number } | null>(null);
  const [isSdlcCardOpen, setIsSdlcCardOpen] = useState(!activeSpec);
  const [showExampleMenu, setShowExampleMenu] = useState(false);

  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [methodFilter, setMethodFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);

  const [editingBaseUrl, setEditingBaseUrl] = useState('');
  const [editingRecipeJson, setEditingRecipeJson] = useState('');
  const [isEditingRecipe, setIsEditingRecipe] = useState(false);
  const [verifyingRecipe, setVerifyingRecipe] = useState(false);
  const [recipeMsg, setRecipeMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeSpec) {
      setEditingBaseUrl(activeSpec.baseUrl);
      if (!selectedOpId || !activeSpec.operations.some((o) => o.operationId === selectedOpId)) {
        setSelectedOpId(activeSpec.operations[0]?.operationId ?? null);
      }
    } else {
      setIsSdlcCardOpen(true);
      setImportMode('URL');
    }
  }, [activeSpec, selectedOpId]);

  useEffect(() => {
    if (!activeSpec) {
      setSrsDoc(null);
      setSrsReport(null);
      setReusableSrs(null);
      return;
    }
    let cancelled = false;
    api
      .getSrs(activeSpec.id)
      .then((res) => {
        if (cancelled) return;
        setSrsDoc(res.srs);
        setSrsReport(res.coverageReport);
        setReusableSrs(res.reusableSrs ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setSrsDoc(null);
          setSrsReport(null);
          setReusableSrs(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpec?.id, testCasesCount]);

  const selectedOp: ParsedOperation | undefined = activeSpec?.operations.find(
    (o) => o.operationId === selectedOpId,
  );
  const selectedRecipe: PrerequisiteRecipe | undefined = recipes.find(
    (r) => r.operationId === selectedOpId,
  );

  useEffect(() => {
    if (selectedRecipe) {
      setEditingRecipeJson(
        JSON.stringify(
          { steps: selectedRecipe.steps, teardownSteps: selectedRecipe.teardownSteps },
          null,
          2,
        ),
      );
      setIsEditingRecipe(false);
      setRecipeMsg(null);
    }
  }, [selectedRecipe?.id]);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setImporting(true);
    try {
      let targetSpecId = activeSpec?.id;
      const effectiveMode = !activeSpec && importMode === 'KEEP_CURRENT' ? 'URL' : importMode;

      // Step A: Import or keep OpenAPI/Swagger specification
      if (effectiveMode !== 'KEEP_CURRENT') {
        const trimmedRaw = rawInput.trim();
        const pastedUrlInRaw = effectiveMode === 'RAW' && /^https?:\/\/\S+$/i.test(trimmedRaw);
        if (pastedUrlInRaw) {
          onUrlInputChange(trimmedRaw);
          setImportMode('URL');
        }
        const res = await api.importSpec({
          url: effectiveMode === 'URL' ? urlInput : pastedUrlInRaw ? trimmedRaw : undefined,
          rawContent: effectiveMode === 'RAW' && !pastedUrlInRaw ? rawInput : undefined,
          baseUrlOverride: baseUrlOverride || undefined,
          versionLabel,
        });
        targetSpecId = res.spec.id;
        onSpecImported(res.spec, res.recipes);
      }

      if (!targetSpecId) {
        throw new Error(
          lang === 'vi'
            ? 'Vui lòng nhập đường dẫn hoặc file OpenAPI / Swagger.'
            : 'Please provide an OpenAPI / Swagger URL or file.',
        );
      }

      // Step B: Attach & map SRS / Requirement document if provided
      if (srsRawInput.trim()) {
        let contentToImport = srsRawInput.trim();
        if (/^https?:\/\/\S+$/i.test(contentToImport)) {
          const resp = await fetch(contentToImport);
          if (!resp.ok) throw new Error(`Failed to fetch SRS URL (HTTP ${resp.status})`);
          contentToImport = await resp.text();
        }
        const srsRes = await api.importSrs(targetSpecId, {
          title: srsTitleInput.trim() || undefined,
          rawContent: contentToImport,
        });
        setSrsDoc(srsRes.srs);
        setSrsReport(srsRes.coverageReport);
        setReusableSrs(null);
      } else if (effectiveMode === 'KEEP_CURRENT') {
        throw new Error(
          lang === 'vi'
            ? 'Hãy dán hoặc chọn file SRS/Requirement ở cột ① (hoặc chọn tab Link/File ở cột ② để nhập Swagger mới).'
            : 'Paste or upload an SRS/Requirement file in column ① (or switch column ② to import a new Swagger).',
        );
      }

      setIsSdlcCardOpen(false);
      setImportMode('KEEP_CURRENT');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportMode('RAW');
    setRawInput(text);
  };

  const handleSrsFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const extractedText = await readUploadedRequirementFile(file);
      setSrsTitleInput(file.name.replace(/\.[^.]+$/, ''));
      setSrsRawInput(extractedText);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveBaseUrl = async () => {
    if (!activeSpec || !editingBaseUrl.trim()) return;
    try {
      const res = await api.updateSpec(activeSpec.id, { baseUrl: editingBaseUrl.trim() });
      onSpecUpdated(res.spec);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleVerifyChain = async () => {
    if (!selectedRecipe || !activeSpec) return;
    setVerifyingRecipe(true);
    setRecipeMsg(null);
    try {
      const res = await api.verifyRecipe(selectedRecipe.id, activeSpec.baseUrl);
      onRecipeUpdated(res.recipe);
      setRecipeMsg(
        res.probe.verified
          ? `Setup chain verified (${res.probe.traces.length} HTTP call(s) succeeded).`
          : `Chain failed: ${res.probe.error || 'Non-2xx status'}`,
      );
    } catch (err) {
      setRecipeMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyingRecipe(false);
    }
  };

  const handleSaveRecipeJson = async () => {
    if (!selectedRecipe) return;
    setRecipeMsg(null);
    try {
      const parsed = JSON.parse(editingRecipeJson) as {
        steps: PrerequisiteRecipe['steps'];
        teardownSteps: PrerequisiteRecipe['teardownSteps'];
      };
      const res = await api.updateRecipe(selectedRecipe.id, {
        steps: parsed.steps,
        teardownSteps: parsed.teardownSteps,
      });
      onRecipeUpdated(res.recipe);
      setIsEditingRecipe(false);
      setRecipeMsg('Prerequisite recipe saved and linked test footprints updated.');
    } catch (err) {
      setRecipeMsg(`Invalid Recipe JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const filteredOps = (activeSpec?.operations ?? []).filter((op) => {
    if (methodFilter !== 'ALL' && op.method !== methodFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      op.operationId.toLowerCase().includes(q) ||
      op.path.toLowerCase().includes(q) ||
      op.summary.toLowerCase().includes(q)
    );
  });

  const formatConstraintRule = (f: FieldConstraint): string => {
    const rules: string[] = [];
    if (f.format) rules.push(`format:${f.format}`);
    if (f.minLength !== undefined) rules.push(`minLen:${f.minLength}`);
    if (f.maxLength !== undefined) rules.push(`maxLen:${f.maxLength}`);
    if (f.minimum !== undefined) rules.push(`min:${f.minimum}`);
    if (f.maximum !== undefined) rules.push(`max:${f.maximum}`);
    if (f.exclusiveMinimum !== undefined) rules.push(`>${f.exclusiveMinimum}`);
    if (f.constValue !== undefined) rules.push(`const:"${String(f.constValue)}"`);
    if (f.enum) rules.push(`enum:[${f.enum.join(',')}]`);
    if (f.nullable) rules.push('nullable');
    return rules.join(' • ') || '—';
  };

  return (
    <div className="space-y-4">
      {/* Unified SDLC Input Card: ① Business SRS/Requirement (BA) <-> ② OpenAPI/Swagger (Dev) */}
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm font-semibold text-slate-900">{t.sdlcCardTitle}</h2>
            {activeSpec && !isSdlcCardOpen && (
              <div className="flex items-center gap-1.5 text-xs flex-wrap">
                <span
                  className={`px-2 py-0.5 rounded border font-medium ${
                    srsDoc
                      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  ① SRS: {srsDoc ? `${srsDoc.title} (${srsDoc.requirements.length} REQs · ${srsDoc.mappingStatus})` : lang === 'vi' ? 'Chưa gắn' : 'None'}
                </span>
                <span className="text-slate-400">↔</span>
                <span className="px-2 py-0.5 rounded border bg-slate-100 text-slate-800 border-slate-200 font-medium">
                  ② Swagger: {activeSpec.title} ({activeSpec.operations.length} APIs)
                </span>
              </div>
            )}
          </div>

          {activeSpec && (
            <button
              type="button"
              onClick={() => {
                if (!isSdlcCardOpen) {
                  setImportMode('KEEP_CURRENT');
                  if (srsDoc && !srsRawInput) {
                    setSrsTitleInput(srsDoc.title);
                    setSrsRawInput(srsDoc.rawContent);
                  }
                }
                setIsSdlcCardOpen((v) => !v);
              }}
              className="px-2.5 py-1 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-md inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{isSdlcCardOpen ? t.cancel : t.sdlcEditInputsBtn}</span>
              {isSdlcCardOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>

        {isSdlcCardOpen && (
          <form onSubmit={handleImport} className="mt-3 space-y-3 border-t border-slate-100 pt-3">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Column 1: BA SRS / Requirement Input */}
              <div className="border border-indigo-200/80 bg-indigo-50/20 rounded-md p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-indigo-600" />
                    <span className="text-xs font-semibold text-slate-900">{t.sdlcSrsColTitle}</span>
                  </div>
                  <div className="flex items-center gap-2 relative">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowExampleMenu((v) => !v)}
                        className="text-[11px] text-indigo-700 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>{t.sdlcDownloadExamples}</span>
                      </button>
                      {showExampleMenu && (
                        <div className="absolute right-0 mt-1 w-80 bg-white border border-slate-200 rounded-md shadow-lg z-20 py-1">
                          {SRS_DOWNLOAD_EXAMPLES.map((ex) => (
                            <a
                              key={ex.slug}
                              href={`/api/srs-examples/${ex.slug}`}
                              onClick={() => setShowExampleMenu(false)}
                              className="block px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100"
                            >
                              {ex.label}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                    <label className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 px-2 py-0.5 rounded cursor-pointer hover:bg-slate-50">
                      <Upload className="w-3 h-3" />
                      <span>{t.srsUploadFile}</span>
                      <input
                        type="file"
                        accept=".md,.txt,.csv,.json,.docx"
                        onChange={handleSrsFileUpload}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>

                <input
                  type="text"
                  value={srsTitleInput}
                  onChange={(e) => setSrsTitleInput(e.target.value)}
                  placeholder={
                    lang === 'vi'
                      ? 'Tên tài liệu SRS (tùy chọn — tự lấy tên file nếu tải lên)'
                      : 'SRS Title (optional — auto-filled from uploaded filename)'
                  }
                  className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white"
                />
                <textarea
                  rows={4}
                  value={srsRawInput}
                  onChange={(e) => setSrsRawInput(e.target.value)}
                  placeholder={
                    lang === 'vi'
                      ? 'Dán bất kỳ SRS / Requirement nào (User Story "Là... tôi muốn...", câu "phải/shall", Given/When/Then, bảng BA Markdown/CSV, link URL .md/.txt hoặc chọn file .docx/.md ở trên)...'
                      : 'Paste any SRS / Requirements (User Stories, "The system shall...", Given/When/Then, Markdown/CSV tables, raw .md URL, or upload .docx/.md above)...'
                  }
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                />
              </div>

              {/* Column 2: Developer OpenAPI / Swagger Input */}
              <div className="border border-slate-200 bg-slate-50/50 rounded-md p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-slate-900">{t.sdlcSwaggerColTitle}</span>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[11px]">
                      {activeSpec && (
                        <button
                          type="button"
                          onClick={() => setImportMode('KEEP_CURRENT')}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            importMode === 'KEEP_CURRENT'
                              ? 'bg-slate-900 text-white font-medium'
                              : 'text-slate-600'
                          }`}
                        >
                          {lang === 'vi' ? 'Spec Đang Mở' : 'Current Spec'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setImportMode('URL')}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          importMode === 'URL' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                        }`}
                      >
                        {t.importUrlMode}
                      </button>
                      <button
                        type="button"
                        onClick={() => setImportMode('RAW')}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          importMode === 'RAW' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                        }`}
                      >
                        {t.importRawMode}
                      </button>
                    </div>
                    <label className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 px-2 py-0.5 rounded cursor-pointer hover:bg-slate-50">
                      <Upload className="w-3 h-3" />
                      <span>.json/.yaml</span>
                      <input
                        type="file"
                        accept=".json,.yaml,.yml"
                        onChange={handleFileUpload}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>

                {importMode === 'KEEP_CURRENT' && activeSpec ? (
                  <div className="p-3 bg-white border border-slate-200 rounded text-xs text-slate-700 space-y-1">
                    <div className="font-semibold text-slate-900">
                      {activeSpec.title} ({activeSpec.operations.length} APIs)
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">{activeSpec.baseUrl}</div>
                    <div className="text-[11px] text-slate-500">
                      {lang === 'vi'
                        ? 'SRS ở cột ① sẽ đối chiếu trực tiếp vào Spec đang mở (không tạo trùng Spec mới). Chọn "Link Swagger URL" nếu muốn nhập Swagger khác.'
                        : 'Column ① SRS will be mapped directly against this open spec without creating a duplicate spec.'}
                    </div>
                  </div>
                ) : (
                  <>
                    {importMode === 'URL' ? (
                      <input
                        id="swagger-url"
                        type="url"
                        required
                        value={urlInput}
                        onChange={(e) => onUrlInputChange(e.target.value)}
                        placeholder={t.importUrlPlaceholder}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                      />
                    ) : (
                      <textarea
                        id="swagger-raw"
                        rows={3}
                        required
                        value={rawInput}
                        onChange={(e) => setRawInput(e.target.value)}
                        placeholder="Paste OpenAPI 3.0 / 3.1 / Swagger 2.0 JSON or YAML..."
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                      />
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        id="base-override"
                        type="text"
                        value={baseUrlOverride}
                        onChange={(e) => setBaseUrlOverride(e.target.value)}
                        placeholder="Base URL (auto-detected)"
                        className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white font-mono"
                      />
                      <input
                        id="ver-label"
                        value={versionLabel}
                        onChange={(e) => setVersionLabel(e.target.value)}
                        placeholder={t.specLabelPlaceholder}
                        className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white"
                      />
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                {!srsRawInput.trim()
                  ? t.sdlcNoSrsWarn
                  : lang === 'vi'
                    ? 'Sẵn sàng bóc tách yêu cầu SRS (Rule-based + SKILL.md) và đối chiếu với Swagger.'
                    : 'Ready to parse SRS requirements (Rule-based + SKILL.md) and map against Swagger.'}
              </span>
              <button
                type="submit"
                disabled={importing}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                {importing
                  ? t.importingBtn
                  : importMode === 'KEEP_CURRENT' && activeSpec
                    ? t.sdlcUpdateSrsOnlyBtn
                    : t.sdlcAnalyzeBothBtn}
              </button>
            </div>

            {error && (
              <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
                {error}
              </div>
            )}
          </form>
        )}
      </section>

      {!activeSpec ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <FileCode2 className="w-10 h-10 text-slate-400 mx-auto mb-2" />
          <h3 className="text-sm font-semibold text-slate-900">{t.noSpecTitle}</h3>
          <p className="text-xs text-slate-500 mt-1">{t.noSpecDesc}</p>
        </div>
      ) : (
        <>
          <SrsMappingPanel
            lang={lang}
            activeSpec={activeSpec}
            srs={srsDoc}
            report={srsReport}
            reusableSrs={reusableSrs}
            onSrsUpdated={(nextSrs, nextReport) => {
              setSrsDoc(nextSrs);
              setSrsReport(nextReport);
            }}
            onRequestOpenInput={() => {
              setImportMode('KEEP_CURRENT');
              if (srsDoc) {
                setSrsTitleInput(srsDoc.title);
                setSrsRawInput(srsDoc.rawContent);
              }
              setIsSdlcCardOpen(true);
            }}
            onTestsChanged={onTestsChanged}
            onNavigateToStudio={onNavigateToStudio}
          />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Operations List */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
            <div className="p-3 border-b border-slate-200 space-y-2 bg-slate-50">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  {t.operationsHeading} ({filteredOps.length}/{activeSpec.operations.length})
                </span>
                <span className="text-xs font-mono text-slate-500">
                  OpenAPI {activeSpec.openApiVersion}
                </span>
              </div>
              <input
                type="search"
                aria-label="Filter operations"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.filterOpsPlaceholder}
                className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white"
              />
              <div className="flex flex-wrap gap-1">
                {['ALL', 'GET', 'POST', 'PUT', 'DELETE'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethodFilter(m)}
                    className={`px-2 py-0.5 text-[11px] font-semibold rounded cursor-pointer ${
                      methodFilter === m
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <ul role="list" className="divide-y divide-slate-100 max-h-[640px] overflow-y-auto">
              {filteredOps.map((op) => {
                const rcp = recipes.find((r) => r.operationId === op.operationId);
                const isSelected = op.operationId === selectedOpId;
                return (
                  <li key={op.operationId}>
                    <button
                      type="button"
                      onClick={() => setSelectedOpId(op.operationId)}
                      className={`w-full text-left px-3 py-2.5 transition-colors cursor-pointer ${
                        isSelected ? 'bg-blue-50/80 border-l-4 border-blue-600' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-bold rounded border font-mono ${
                            METHOD_COLORS[op.method] || 'bg-slate-100 text-slate-800'
                          }`}
                        >
                          {op.method}
                        </span>
                        <div className="flex items-center gap-1">
                          {op.hasConflict409 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200 rounded">
                              409 State
                            </span>
                          )}
                          {rcp?.verifiedStatus === 'VERIFIED' && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-label="Verified Setup Chain" />
                          )}
                        </div>
                      </div>
                      <div className="mt-1 text-xs font-mono font-medium text-slate-900 truncate">
                        {op.path}
                      </div>
                      <div className="text-[11px] text-slate-500 flex justify-between mt-0.5">
                        <span>{op.summary}</span>
                        <span className="font-mono">{op.operationId}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          {/* Right Operation & Prerequisite Recipe Detail */}
          <div className="lg:col-span-8 space-y-4">
            {/* Target Base URL Bar */}
            <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-[260px]">
                <span className="text-xs font-semibold text-slate-600 whitespace-nowrap">{t.targetBaseUrl}</span>
                <input
                  type="text"
                  aria-label="Target Base URL"
                  value={editingBaseUrl}
                  onChange={(e) => setEditingBaseUrl(e.target.value)}
                  className="flex-1 px-2.5 py-1 text-xs font-mono border border-slate-300 rounded"
                />
                <button
                  type="button"
                  onClick={handleSaveBaseUrl}
                  className="px-2.5 py-1 text-xs font-medium bg-slate-800 text-white rounded hover:bg-slate-900 flex items-center gap-1 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {t.saveUrl}
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigateToStudio(selectedOp?.operationId)}
                className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {t.openInStudio}
              </button>
            </div>

            {selectedOp && (
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
                <div className="border-b border-slate-200 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2 py-0.5 text-xs font-bold rounded border font-mono ${
                        METHOD_COLORS[selectedOp.method] || ''
                      }`}
                    >
                      {selectedOp.method}
                    </span>
                    <code className="text-sm font-semibold text-slate-900">{selectedOp.path}</code>
                    <span className="text-xs font-mono text-slate-500">({selectedOp.operationId})</span>
                  </div>
                  {selectedOp.description && (
                    <p className="text-xs text-slate-600 mt-2 leading-relaxed">{selectedOp.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 mt-2">
                    <span className="text-[11px] font-semibold text-slate-500">{t.declaredResponses}</span>
                    {selectedOp.responseStatuses.map((st) => (
                      <span
                        key={st}
                        className="px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-800 rounded border border-slate-200"
                      >
                        {st}
                      </span>
                    ))}
                    {selectedOp.disallowAdditionalProperties && (
                      <span className="px-2 py-0.5 text-[11px] font-medium bg-rose-50 text-rose-700 border border-rose-200 rounded">
                        additionalProperties: false
                      </span>
                    )}
                  </div>
                </div>

                {/* Schema Constraints Table */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 mb-2">
                    {t.schemaRulesHeading}
                  </h3>
                  {selectedOp.pathParams.length + selectedOp.queryParams.length + selectedOp.bodyFields.length === 0 ? (
                    <p className="text-xs text-slate-500 italic">{t.noInputParams}</p>
                  ) : (
                    <div className="overflow-x-auto border border-slate-200 rounded-md">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-3 py-1.5 text-left">{t.colField}</th>
                            <th className="px-3 py-1.5 text-left">{t.colIn}</th>
                            <th className="px-3 py-1.5 text-left">{t.colType}</th>
                            <th className="px-3 py-1.5 text-left">{t.colRequired}</th>
                            <th className="px-3 py-1.5 text-left">{t.colRules}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {[...selectedOp.pathParams, ...selectedOp.queryParams, ...selectedOp.bodyFields].map((f) => (
                            <tr key={`${f.in}-${f.name}`}>
                              <td className="px-3 py-1.5 font-mono font-medium text-slate-900">{f.name}</td>
                              <td className="px-3 py-1.5 text-slate-500">{f.in}</td>
                              <td className="px-3 py-1.5 font-mono text-slate-700">{f.type}</td>
                              <td className="px-3 py-1.5">
                                {f.required ? (
                                  <span className="text-rose-700 font-semibold">{t.yes}</span>
                                ) : (
                                  <span className="text-slate-400">{t.optional}</span>
                                )}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-[11px] text-blue-700">
                                {formatConstraintRule(f)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Layer 1 Candidate Links & State Signals */}
                {(selectedOp.candidateLinks.length > 0 || selectedOp.stateHints.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-3">
                      <h4 className="text-xs font-semibold text-slate-800 mb-1.5">
                        {t.layer1Title}
                      </h4>
                      {selectedOp.candidateLinks.length === 0 ? (
                        <p className="text-xs text-slate-500">{t.layer1Empty}</p>
                      ) : (
                        <ul className="space-y-1 text-xs">
                          {selectedOp.candidateLinks.map((l) => (
                            <li key={l.paramName} className="font-mono text-[11px] text-slate-700">
                              <span className="font-semibold text-blue-700">{l.paramName}</span> &larr;{' '}
                              {l.sourceOperationId} ({l.responseJsonPath})
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="bg-amber-50/60 border border-amber-200 rounded-md p-3">
                      <h4 className="text-xs font-semibold text-amber-900 mb-1.5">
                        {t.stateHintsTitle}
                      </h4>
                      {selectedOp.stateHints.length === 0 ? (
                        <p className="text-xs text-slate-500">{t.stateHintsEmpty}</p>
                      ) : (
                        <ul className="space-y-1 text-xs text-amber-900 list-disc list-inside">
                          {selectedOp.stateHints.map((h, idx) => (
                            <li key={idx}>{h}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                )}

                {/* Layer 2 & 3: Version-Specific Prerequisite Recipe + Live Dry-Run Probe */}
                {selectedRecipe && (
                  <div className="border border-blue-200 bg-blue-50/30 rounded-lg p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-blue-950">
                            {t.recipeHeading}
                          </h3>
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                              selectedRecipe.verifiedStatus === 'VERIFIED'
                                ? 'bg-emerald-100 text-emerald-800'
                                : selectedRecipe.verifiedStatus === 'FAILED'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {selectedRecipe.verifiedStatus}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">{selectedRecipe.description}</p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setIsEditingRecipe((v) => !v)}
                          className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                        >
                          {isEditingRecipe ? t.cancelEdit : t.editRecipeJson}
                        </button>
                        <button
                          type="button"
                          disabled={verifyingRecipe}
                          onClick={handleVerifyChain}
                          className="px-3 py-1 text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          {verifyingRecipe ? t.verifyingChain : t.verifyChain}
                        </button>
                      </div>
                    </div>

                    {recipeMsg && (
                      <div className="text-xs px-3 py-1.5 rounded bg-white border border-blue-200 text-slate-800 flex items-center gap-1.5">
                        {selectedRecipe.verifiedStatus === 'FAILED' ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        )}
                        <span>{recipeMsg}</span>
                      </div>
                    )}

                    {isEditingRecipe ? (
                      <div className="space-y-2">
                        <textarea
                          rows={10}
                          aria-label="Prerequisite Recipe JSON"
                          value={editingRecipeJson}
                          onChange={(e) => setEditingRecipeJson(e.target.value)}
                          className="w-full p-2.5 text-xs font-mono bg-slate-900 text-slate-100 rounded-md"
                        />
                        <button
                          type="button"
                          onClick={handleSaveRecipeJson}
                          className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer"
                        >
                          {t.saveRecipeBtn}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {selectedRecipe.steps.length === 0 ? (
                          <div className="text-xs text-slate-500 bg-white border border-slate-200 rounded px-3 py-2">
                            {t.standaloneOp}
                          </div>
                        ) : (
                          selectedRecipe.steps.map((st, idx) => (
                            <div
                              key={st.id}
                              className="bg-white border border-slate-200 rounded px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-800 font-bold text-[11px] inline-flex items-center justify-center">
                                  {idx + 1}
                                </span>
                                <span className="font-mono font-semibold text-slate-800">
                                  {st.method} {st.path}
                                </span>
                              </div>
                              <div className="text-[11px] font-mono text-emerald-700">
                                {st.extractions.map((e) => `${e.variableName} <- ${e.jsonPath}`).join(', ') ||
                                  'state mutation'}
                              </div>
                            </div>
                          ))
                        )}
                        {selectedRecipe.teardownSteps.map((td) => (
                          <div
                            key={td.id}
                            className="bg-amber-50 border border-amber-200 rounded px-3 py-1.5 text-xs flex items-center justify-between"
                          >
                            <span className="font-semibold text-amber-900">{t.teardownLabel}</span>
                            <span className="font-mono text-amber-800">
                              {td.method} {td.path}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {selectedRecipe.lastVerifyLog && selectedRecipe.lastVerifyLog.length > 0 && (
                      <div className="bg-white border border-slate-200 rounded p-2.5 space-y-1">
                        <div className="text-[11px] font-semibold text-slate-600">
                          {t.latestProbeLabel} ({selectedRecipe.lastVerifiedAt}):
                        </div>
                        {selectedRecipe.lastVerifyLog.map((tr) => (
                          <div key={tr.stepId} className="text-[11px] font-mono flex flex-wrap justify-between gap-2 text-slate-700">
                            <span>
                              [{tr.phase}] {tr.resolvedRequest.method} {tr.resolvedRequest.url}
                            </span>
                            <span className={tr.success ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                              HTTP {tr.response?.status ?? 'ERR'} ({tr.latencyMs}ms){' '}
                              {Object.keys(tr.extractedVariables).length > 0 &&
                                `-> ${JSON.stringify(tr.extractedVariables)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        </>
      )}
    </div>
  );
}
