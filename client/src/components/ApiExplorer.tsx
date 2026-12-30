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
  Pencil,
} from 'lucide-react';
import { api, type CleanSpec } from '../api';
import { readUploadedRequirementFile } from '../docxReader';
import { dict, type Lang } from '../i18n';
import type {
  FieldConstraint,
  HttpMethod,
  ParsedOperation,
  PrerequisiteRecipe,
  SrsCoverageReport,
  SrsDocumentRecord,
  TestCase,
} from '../../../shared/types';
import { SrsMappingPanel } from './SrsMappingPanel';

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
  const [importMode, setImportMode] = useState<'URL' | 'RAW' | 'SRS'>('URL');
  const [rawInput, setRawInput] = useState('');
  const [srsInput, setSrsInput] = useState('');
  const [srsProjectTitle, setSrsProjectTitle] = useState('');
  const [versionLabel, setVersionLabel] = useState('');
  const [baseUrlOverride, setBaseUrlOverride] = useState('');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanSuccessMsg, setScanSuccessMsg] = useState<string | null>(null);

  const [srsDoc, setSrsDoc] = useState<SrsDocumentRecord | null>(null);
  const [srsReport, setSrsReport] = useState<SrsCoverageReport | null>(null);
  const [reusableSrs, setReusableSrs] = useState<{ id: string; title: string; count: number } | null>(null);

  const [methodFilter, setMethodFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);

  // Inline endpoint method/path editing for SRS-scanned or custom operations
  const [isEditingEndpoint, setIsEditingEndpoint] = useState(false);
  const [editOpMethod, setEditOpMethod] = useState<HttpMethod>('GET');
  const [editOpPath, setEditOpPath] = useState('');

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
    if (selectedOp) {
      setEditOpMethod(selectedOp.method);
      setEditOpPath(selectedOp.path);
      setIsEditingEndpoint(false);
    }
  }, [selectedOp?.operationId]);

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
    setScanSuccessMsg(null);
    setImporting(true);
    try {
      if (importMode === 'SRS') {
        let content = srsInput.trim();
        if (/^https?:\/\/\S+$/i.test(content)) {
          const resp = await fetch(content);
          if (!resp.ok) throw new Error(`Failed to fetch SRS URL (HTTP ${resp.status})`);
          content = await resp.text();
        }
        const res = await api.importSrsAsProject({
          rawContent: content,
          title: srsProjectTitle.trim() || undefined,
          baseUrlOverride: baseUrlOverride.trim() || undefined,
          versionLabel: versionLabel.trim() || undefined,
        });
        onSpecImported(res.spec, res.recipes);
        setSelectedOpId(res.spec.operations[0]?.operationId ?? null);
        setScanSuccessMsg(
          lang === 'vi'
            ? `Đã quét tài liệu SRS và tạo dự án mới "${res.spec.title}" với ${res.scannedCount} API cần test!`
            : `Scanned SRS and created standalone project "${res.spec.title}" with ${res.scannedCount} testable APIs!`,
        );
        return;
      }

      const trimmedRaw = rawInput.trim();
      const pastedUrlInRaw = importMode === 'RAW' && /^https?:\/\/\S+$/i.test(trimmedRaw);
      if (pastedUrlInRaw) {
        onUrlInputChange(trimmedRaw);
        setImportMode('URL');
      }
      const res = await api.importSpec({
        url: importMode === 'URL' ? urlInput : pastedUrlInRaw ? trimmedRaw : undefined,
        rawContent: importMode === 'RAW' && !pastedUrlInRaw ? rawInput : undefined,
        baseUrlOverride: baseUrlOverride || undefined,
        versionLabel,
      });
      onSpecImported(res.spec, res.recipes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const lower = file.name.toLowerCase();
    if (importMode === 'SRS' || lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.docx') || lower.endsWith('.csv')) {
      try {
        const extracted = await readUploadedRequirementFile(file);
        setImportMode('SRS');
        setSrsInput(extracted);
        if (!srsProjectTitle.trim()) {
          setSrsProjectTitle('');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const text = await file.text();
    setImportMode('RAW');
    setRawInput(text);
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

  const handleSaveOperationEndpoint = async () => {
    if (!activeSpec || !selectedOp || !editOpPath.trim()) return;
    setError(null);
    try {
      const res = await api.updateSpecOperation(activeSpec.id, selectedOp.operationId, {
        method: editOpMethod,
        path: editOpPath.trim(),
      });
      onSpecImported(res.spec, res.recipes);
      setIsEditingEndpoint(false);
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
    if (f.pattern) rules.push(`pattern:${f.pattern}`);
    if (f.constValue !== undefined) rules.push(`const:"${String(f.constValue)}"`);
    if (f.enum) rules.push(`enum:[${f.enum.join(',')}]`);
    if (f.nullable) rules.push('nullable');
    return rules.join(' • ') || '—';
  };

  return (
    <div className="space-y-4">
      {/* Single Clean Importer Card: Swagger URL | Swagger File | SRS / Requirement -> Scan APIs */}
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <form onSubmit={handleImport} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                {lang === 'vi' ? 'Nhập Đặc Tả API / Tài Liệu SRS' : 'Import API Spec / SRS Requirements'}
              </h2>
              <div className="inline-flex rounded-md border border-slate-200 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setImportMode('URL')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    importMode === 'URL' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                  }`}
                >
                  {t.importUrlMode}
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('RAW')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    importMode === 'RAW' ? 'bg-slate-900 text-white font-medium' : 'text-slate-600'
                  }`}
                >
                  {t.importRawMode}
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('SRS')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    importMode === 'SRS' ? 'bg-indigo-600 text-white font-medium' : 'text-slate-600'
                  }`}
                >
                  {lang === 'vi' ? 'Tài Liệu SRS / Requirement' : 'SRS / Requirements'}
                </button>
              </div>
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:text-slate-900">
              <Upload className="w-3.5 h-3.5" />
              <span>
                {importMode === 'SRS'
                  ? lang === 'vi'
                    ? 'Chọn File (.md, .txt, .docx, .csv)'
                    : 'Choose File (.md, .txt, .docx, .csv)'
                  : t.loadFile}
              </span>
              <input
                type="file"
                accept={importMode === 'SRS' ? '.md,.txt,.docx,.csv,.json' : '.json,.yaml,.yml,.md,.txt,.docx,.csv'}
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            {importMode === 'URL' && (
              <div className="md:col-span-5">
                <label htmlFor="swagger-url" className="sr-only">Swagger URL</label>
                <input
                  id="swagger-url"
                  type="url"
                  required
                  value={urlInput}
                  onChange={(e) => onUrlInputChange(e.target.value)}
                  placeholder={t.importUrlPlaceholder}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            )}

            {importMode === 'RAW' && (
              <div className="md:col-span-5">
                <label htmlFor="swagger-raw" className="sr-only">Raw OpenAPI Content</label>
                <textarea
                  id="swagger-raw"
                  rows={2}
                  required
                  value={rawInput}
                  onChange={(e) => setRawInput(e.target.value)}
                  placeholder="Paste OpenAPI 3.0 / 3.1 / Swagger 2.0 JSON or YAML..."
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            )}

            {importMode === 'SRS' && (
              <div className="md:col-span-5 space-y-1.5">
                <input
                  type="text"
                  value={srsProjectTitle}
                  onChange={(e) => setSrsProjectTitle(e.target.value)}
                  placeholder={
                    lang === 'vi'
                      ? 'Tên dự án (tùy chọn — tự động nhận diện từ tiêu đề SRS)'
                      : 'Project name (optional — auto-detected from SRS heading)'
                  }
                  className="w-full px-3 py-1 text-xs border border-slate-300 rounded-md"
                />
                <textarea
                  id="srs-raw"
                  rows={4}
                  required
                  value={srsInput}
                  onChange={(e) => setSrsInput(e.target.value)}
                  placeholder={
                    lang === 'vi'
                      ? 'Dán hoặc chọn file SRS / Requirement (.md, .docx, .txt, .csv) — hệ thống sẽ tự quét các mục chức năng, bảng ràng buộc dữ liệu và phân quyền thành danh sách API độc lập để test...'
                      : 'Paste or upload any SRS / Requirement file (.md, .docx, .txt, .csv) — automatically scans functional requirements & validation rules into testable APIs...'
                  }
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
            )}

            <div className="md:col-span-3">
              <label htmlFor="base-override" className="sr-only">Base URL Override</label>
              <input
                id="base-override"
                type="text"
                value={baseUrlOverride}
                onChange={(e) => setBaseUrlOverride(e.target.value)}
                placeholder={
                  importMode === 'SRS'
                    ? 'Base URL (e.g. http://localhost:3000)'
                    : 'Base URL (auto-detected)'
                }
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="ver-label" className="sr-only">Version Label</label>
              <input
                id="ver-label"
                value={versionLabel}
                onChange={(e) => setVersionLabel(e.target.value)}
                placeholder={t.specLabelPlaceholder}
                className="w-full px-2 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              />
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={importing}
                className={`w-full px-3 py-1.5 ${
                  importMode === 'SRS'
                    ? 'bg-indigo-600 hover:bg-indigo-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                } disabled:opacity-50 text-white text-sm font-medium rounded-md flex items-center justify-center gap-1.5 cursor-pointer`}
              >
                {importMode === 'SRS' ? <Sparkles className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
                {importing
                  ? t.importingBtn
                  : importMode === 'SRS'
                    ? lang === 'vi'
                      ? 'Quét API Từ SRS'
                      : 'Scan APIs'
                    : t.importBtn}
              </button>
            </div>
          </div>

          {scanSuccessMsg && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2 flex items-center justify-between gap-2">
              <span>{scanSuccessMsg}</span>
              <button
                type="button"
                onClick={() => onNavigateToStudio()}
                className="px-2.5 py-1 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded shrink-0 cursor-pointer"
              >
                {lang === 'vi' ? 'Sang Bộ Test Để Sinh Test Case →' : 'Go to Test Studio →'}
              </button>
            </div>
          )}

          {error && (
            <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
              {error}
            </div>
          )}
        </form>
      </section>

      {!activeSpec ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <FileCode2 className="w-10 h-10 text-slate-400 mx-auto mb-2" />
          <h3 className="text-sm font-semibold text-slate-900">{t.noSpecTitle}</h3>
          <p className="text-xs text-slate-500 mt-1">{t.noSpecDesc}</p>
        </div>
      ) : (
        <>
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
                  {['ALL', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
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
                        <div className="text-[11px] text-slate-500 flex justify-between gap-2 mt-0.5">
                          <span className="truncate">{op.summary}</span>
                          <span className="font-mono shrink-0">{op.operationId}</span>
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
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <span className="text-xs font-semibold text-slate-600 whitespace-nowrap">{t.targetBaseUrl}</span>
                  {editingBaseUrl.includes('/api/sandbox/') && (
                    <span
                      title={
                        lang === 'vi'
                          ? 'Server giả lập hợp đồng OpenAPI chạy sẵn trên API TestBench — đổi sang URL Backend thật bất cứ lúc nào'
                          : 'Built-in OpenAPI contract sandbox running on API TestBench — swap to a real backend URL anytime'
                      }
                      className="px-2 py-0.5 text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full whitespace-nowrap"
                    >
                      {lang === 'vi' ? 'Sandbox tự động từ SRS' : 'Built-in SRS Sandbox'}
                    </span>
                  )}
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
                  onClick={() => onNavigateToStudio('ALL')}
                  className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {t.openInStudio}
                </button>
              </div>

              {selectedOp && (
                <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
                  <div className="border-b border-slate-200 pb-3">
                    {!isEditingEndpoint ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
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
                        <button
                          type="button"
                          onClick={() => setIsEditingEndpoint(true)}
                          className="px-2 py-1 text-xs border border-slate-300 hover:bg-slate-50 text-slate-700 rounded inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{lang === 'vi' ? 'Sửa Method / Path' : 'Edit Method / Path'}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={editOpMethod}
                          onChange={(e) => setEditOpMethod(e.target.value as HttpMethod)}
                          className="px-2 py-1 text-xs font-mono font-bold border border-slate-300 rounded bg-white"
                        >
                          {(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={editOpPath}
                          onChange={(e) => setEditOpPath(e.target.value)}
                          className="flex-1 min-w-[220px] px-2.5 py-1 text-xs font-mono border border-slate-300 rounded"
                        />
                        <button
                          type="button"
                          onClick={handleSaveOperationEndpoint}
                          className="px-2.5 py-1 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded cursor-pointer"
                        >
                          {lang === 'vi' ? 'Lưu Endpoint' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditOpMethod(selectedOp.method);
                            setEditOpPath(selectedOp.path);
                            setIsEditingEndpoint(false);
                          }}
                          className="px-2 py-1 text-xs border border-slate-300 rounded bg-white cursor-pointer"
                        >
                          {t.cancel}
                        </button>
                      </div>
                    )}
                    {selectedOp.description && (
                      <p className="text-xs text-slate-600 mt-2 leading-relaxed">{selectedOp.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="text-[11px] font-semibold text-slate-500">{t.declaredResponses}</span>
                      {selectedOp.responseStatuses.map((st) => (
                        <span
                          key={st}
                          className="px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-800"
                        >
                          {st}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Extracted Schema Constraints */}
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 mb-2">
                      {t.schemaRulesHeading}
                    </h4>
                    {[...selectedOp.pathParams, ...selectedOp.queryParams, ...selectedOp.bodyFields].length === 0 ? (
                      <p className="text-xs text-slate-500">{t.noInputParams}</p>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-md">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-2.5 py-1.5">{t.colField}</th>
                              <th className="px-2.5 py-1.5">{t.colIn}</th>
                              <th className="px-2.5 py-1.5">{t.colType}</th>
                              <th className="px-2.5 py-1.5">{t.colRequired}</th>
                              <th className="px-2.5 py-1.5">{t.colRules}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {[
                              ...selectedOp.pathParams,
                              ...selectedOp.queryParams,
                              ...selectedOp.bodyFields,
                            ].map((f) => (
                              <tr key={`${f.in}.${f.name}`}>
                                <td className="px-2.5 py-1.5 font-mono font-medium text-slate-900">{f.name}</td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-600">{f.in}</td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-600">{f.type}</td>
                                <td className="px-2.5 py-1.5">
                                  {f.required ? (
                                    <span className="text-rose-700 font-semibold">{t.yes}</span>
                                  ) : (
                                    <span className="text-slate-400">{t.optional}</span>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-700">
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
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-3">
                      <h4 className="text-xs font-semibold text-slate-800 mb-1.5">{t.layer1Title}</h4>
                      {selectedOp.candidateLinks.length === 0 ? (
                        <p className="text-xs text-slate-500">{t.layer1Empty}</p>
                      ) : (
                        <ul className="space-y-1 text-xs font-mono">
                          {selectedOp.candidateLinks.map((lnk, idx) => (
                            <li key={idx} className="text-slate-700">
                              <span className="text-emerald-700 font-semibold">{lnk.sourceOperationId}</span>
                              ({lnk.responseJsonPath}) &rarr;{' '}
                              <span className="text-blue-700">{lnk.paramName}</span>{' '}
                              <span className="text-[10px] text-slate-500">[{lnk.confidence}]</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="bg-slate-50 border border-slate-200 rounded-md p-3">
                      <h4 className="text-xs font-semibold text-slate-800 mb-1.5">{t.stateHintsTitle}</h4>
                      {selectedOp.stateHints.length === 0 ? (
                        <p className="text-xs text-slate-500">{t.stateHintsEmpty}</p>
                      ) : (
                        <ul className="space-y-1 text-xs text-amber-900">
                          {selectedOp.stateHints.map((h, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                              <span>{h}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {/* Layer 2 & 3 Versioned Prerequisite Recipe */}
                  {selectedRecipe && (
                    <div className="border border-blue-200 bg-blue-50/40 rounded-md p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-bold text-slate-900">{t.recipeHeading}</span>
                          <span className="ml-2 px-2 py-0.5 text-[10px] font-mono bg-white border border-slate-300 rounded">
                            Source: {selectedRecipe.source} • Status: {selectedRecipe.verifiedStatus}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setIsEditingRecipe((v) => !v)}
                            className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            {isEditingRecipe ? t.cancelEdit : t.editRecipeJson}
                          </button>
                          {selectedRecipe.steps.length > 0 && (
                            <button
                              type="button"
                              disabled={verifyingRecipe}
                              onClick={handleVerifyChain}
                              className="px-2.5 py-1 text-xs font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded flex items-center gap-1 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              {verifyingRecipe ? t.verifyingChain : t.verifyChain}
                            </button>
                          )}
                        </div>
                      </div>

                      {recipeMsg && (
                        <div className="text-xs bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono text-slate-800">
                          {recipeMsg}
                        </div>
                      )}

                      {isEditingRecipe ? (
                        <div className="space-y-2">
                          <textarea
                            rows={10}
                            aria-label="Prerequisite Recipe JSON"
                            value={editingRecipeJson}
                            onChange={(e) => setEditingRecipeJson(e.target.value)}
                            className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded bg-white"
                          />
                          <button
                            type="button"
                            onClick={handleSaveRecipeJson}
                            className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded cursor-pointer"
                          >
                            {t.saveRecipeBtn}
                          </button>
                        </div>
                      ) : selectedRecipe.steps.length === 0 ? (
                        <p className="text-xs text-slate-600">{t.standaloneOp}</p>
                      ) : (
                        <ol className="space-y-1.5 text-xs">
                          {selectedRecipe.steps.map((st, idx) => (
                            <li
                              key={st.id}
                              className="bg-white border border-slate-200 rounded px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2"
                            >
                              <div>
                                <span className="font-semibold text-slate-700">
                                  Step {idx + 1}: {st.label}
                                </span>{' '}
                                <code className="text-blue-700">
                                  {st.method} {st.path}
                                </code>
                              </div>
                              <div className="font-mono text-[11px] text-emerald-700">
                                {st.extractions.map((e) => `${e.variableName} <- ${e.jsonPath}`).join(', ')}
                              </div>
                            </li>
                          ))}
                        </ol>
                      )}

                      {selectedRecipe.teardownSteps.length > 0 && !isEditingRecipe && (
                        <div className="text-xs text-slate-600 pt-1">
                          <span className="font-semibold">{t.teardownLabel}</span>{' '}
                          {selectedRecipe.teardownSteps.map((td, idx) => (
                            <span key={td.id} className="font-mono">
                              {idx > 0 ? ', ' : ''}
                              {td.method} {td.path}
                            </span>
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

          {/* Optional Collapsed SRS <-> Swagger Traceability Drawer (Closed by Default) */}
          <details className="bg-white border border-slate-200 rounded-lg">
            <summary className="px-4 py-2.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer select-none">
              {lang === 'vi'
                ? 'Đối chiếu độ phủ SRS ↔ Swagger của dự án này (Tùy chọn mở rộng)'
                : 'Optional: Compare SRS ↔ Swagger Traceability for This Project'}
            </summary>
            <div className="p-3 border-t border-slate-100">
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
                onTestsChanged={onTestsChanged}
                onNavigateToStudio={onNavigateToStudio}
              />
            </div>
          </details>
        </>
      )}
    </div>
  );
}
