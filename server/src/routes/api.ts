import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import type { PlatformStore } from '../db/sqlite.ts';
import {
  fetchOpenApiSpecFromUrl,
  parseOpenApiSpec,
} from '../services/openapiParser.ts';
import {
  scanSrsToOpenApiSpec,
  updateOperationEndpointInSpec,
} from '../services/srsApiScanner.ts';
import { handleSpecSandboxRequest } from '../services/srsSandbox.ts';
import {
  buildDependencyFootprint,
  computeIstqbObligationCoverage,
  computeOperationSchemaHash,
  generateHybridTestSuite,
  generateSchemaTestCases,
  refineRecipesWithAi,
  reviewTestSuiteWithSeniorSkill,
  synthesizePrerequisiteRecipes,
  toTemplatedPath,
} from '../services/testGenerator.ts';
import {
  listAllQaSkills,
  loadBundledSrsExample,
  loadBundledSrsTemplate,
} from '../services/skillLoader.ts';
import {
  buildRuleCheckFromQuickRule,
  buildSrsToSwaggerRtm,
  extractSrsRequirements,
  synthesizeGapTestsFromRtm,
  tagTestCasesWithSrsRequirements,
  type QuickBusinessRuleInput,
} from '../services/srsMapper.ts';
import {
  validateSuiteContracts,
  validateTestCaseContract,
} from '../services/contractValidator.ts';
import {
  compileReadablePlaywrightSpec,
  compileTestCasePlaywrightCode,
  exportPlaywrightSuiteZip,
} from '../services/playwrightCompiler.ts';
import { executeTestSuiteWithPlaywright } from '../services/playwrightRunner.ts';
import {
  analyzeMaintenanceImpact,
  healSuiteToTargetSpec,
} from '../services/maintenanceEngine.ts';
import {
  analyzeRegression, applyAdaptation, generateExpertImpactAdvisory, lockForecast, previewAdaptation, probeTarget,
  RegressionError, regressionHtml, regressionMarkdown, runAdaptation,
} from '../services/regressionWorkflow.ts';
import {
  executeTestSuite,
  normalizeTargetBaseUrl,
  verifyPrerequisiteRecipe,
} from '../services/testRunner.ts';
import {
  exportCsvReport,
  exportExcelReport,
  exportMarkdownReport,
  exportStandaloneHtmlReport,
} from '../services/exporter.ts';
import type { PrerequisiteRecipe, TestCase } from '../../../shared/types.ts';

function mimeTypeForAsset(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.zip') return 'application/zip';
  return 'application/octet-stream';
}

export function createApiRouter(store: PlatformStore): Router {
  const router = Router();

  const buildAiCallOptions = () => {
    const aiCfg = store.getRawGeminiConfig();
    return {
      provider: aiCfg.provider,
      apiKey: aiCfg.apiKey,
      apiKeys: aiCfg.apiKeys,
      model: aiCfg.model,
      openAiBaseUrl: aiCfg.openAiBaseUrl,
      openAiApiKey: aiCfg.openAiApiKey,
      openAiModel: aiCfg.openAiModel,
      cacheLookup: (k: string) => store.getAiCache(k),
      cacheSave: (k: string, h: string, json: string, m: string) => store.setAiCache(k, h, json, m),
    };
  };

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', ai: store.getAiSettings() });
  });

  router.get('/skills', (_req, res) => {
    res.json({
      skills: listAllQaSkills().map(({ role, name, version, description, sha256 }) => ({
        role,
        name,
        version,
        description,
        sha256,
      })),
    });
  });

  // Zero-Cost Multi-Model / Multi-Key / Local OpenAI-Compatible AI Settings
  router.get('/settings', (_req, res) => {
    res.json(store.getAiSettings());
  });

  router.post('/settings', (req, res) => {
    const {
      apiKey,
      apiKeys,
      model,
      clearKey,
      provider,
      openAiBaseUrl,
      openAiApiKey,
      openAiModel,
      clearCache,
    } = req.body ?? {};

    if (clearCache) {
      store.clearAiCache();
    }

    const current = store.getAiSettings();
    const effectiveProvider =
      provider === 'openai-compatible' || provider === 'gemini' ? provider : current.provider;
    const hasIncomingKey =
      (typeof apiKey === 'string' && apiKey.trim().length > 0) ||
      (typeof apiKeys === 'string' && apiKeys.trim().length > 0);
    const hasOpenAiUrl =
      (typeof openAiBaseUrl === 'string' && openAiBaseUrl.trim().length > 0) ||
      Boolean(current.openAiBaseUrl);

    if (
      effectiveProvider === 'gemini' &&
      !clearKey &&
      !clearCache &&
      current.keyPoolSize === 0 &&
      !hasIncomingKey
    ) {
      res.status(400).json({
        error: 'Please enter at least one valid Gemini API Key before saving a Gemini model configuration.',
      });
      return;
    }

    if (effectiveProvider === 'openai-compatible' && !hasOpenAiUrl) {
      res.status(400).json({
        error: 'Please provide an OpenAI-compatible Base URL (e.g. http://localhost:11434/v1 for Ollama or https://api.groq.com/openai/v1 for Groq).',
      });
      return;
    }

    store.setAiSettings({
      apiKey,
      apiKeys,
      model,
      clearKey,
      provider: effectiveProvider,
      openAiBaseUrl,
      openAiApiKey,
      openAiModel,
    });
    res.json(store.getAiSettings());
  });

  // Specs
  router.get('/specs', (_req, res) => {
    const specs = store.listSpecs().map(({ rawSpec: _omit, ...rest }) => rest);
    res.json({ specs });
  });

  router.post('/specs/import', async (req, res) => {
    try {
      const { url, rawContent, baseUrlOverride, versionLabel } = req.body ?? {};
      let specText = rawContent;
      let resolvedUrl = url;

      if (typeof specText === 'string' && /^https?:\/\/\S+$/i.test(specText.trim()) && !url) {
        resolvedUrl = specText.trim();
        specText = undefined;
      }

      if (!specText && typeof resolvedUrl === 'string' && resolvedUrl.trim()) {
        const fetched = await fetchOpenApiSpecFromUrl(resolvedUrl.trim());
        specText = fetched.rawText;
        resolvedUrl = fetched.resolvedSpecUrl;
      }

      if (!specText) {
        res.status(400).json({ error: 'Provide either a Swagger/OpenAPI URL or raw JSON/YAML content.' });
        return;
      }

      const spec = parseOpenApiSpec(specText, {
        sourceUrl: resolvedUrl,
        baseUrlOverride,
        versionLabel: typeof versionLabel === 'string' ? versionLabel.trim() : undefined,
      });
      store.saveSpec(spec);

      const recipes = synthesizePrerequisiteRecipes(spec);
      store.saveRecipes(recipes);

      const { rawSpec: _omit, ...cleanSpec } = spec;
      res.json({ spec: cleanSpec, recipes });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Built-in Stateful OpenAPI Contract Sandbox for SRS-scanned projects
  router.all('/sandbox/:specId/*subpath', (req, res) => {
    const spec = store.getSpec(String(req.params.specId));
    if (!spec) {
      res.status(404).json({ error: 'Sandbox specification not found.' });
      return;
    }
    const rawSub = (req.params as unknown as { subpath?: string | string[] }).subpath;
    const subPath = Array.isArray(rawSub) ? rawSub.join('/') : String(rawSub || '');
    handleSpecSandboxRequest(spec, req, res, subPath);
  });

  // Standalone SRS / Requirement Import -> Scans Functional Requirements & Validation Matrices into API Operations
  router.post('/specs/import-srs', async (req, res) => {
    try {
      const { rawContent, title, baseUrlOverride, versionLabel } = req.body ?? {};
      const localPort = req.socket.localPort || 3001;
      const sandboxOrigin = `http://127.0.0.1:${localPort}`;
      const scanned = await scanSrsToOpenApiSpec({
        rawContent: typeof rawContent === 'string' ? rawContent : '',
        title: typeof title === 'string' ? title : undefined,
        baseUrlOverride: typeof baseUrlOverride === 'string' ? baseUrlOverride : undefined,
        sandboxOrigin,
        versionLabel: typeof versionLabel === 'string' ? versionLabel : undefined,
        aiOptions: buildAiCallOptions(),
      });
      store.saveSpec(scanned.spec);
      store.saveRecipes(scanned.recipes);
      store.saveSrsDocument(scanned.srs, scanned.coverageReport);

      const { rawSpec: _omit, ...cleanSpec } = scanned.spec;
      res.json({
        spec: cleanSpec,
        recipes: scanned.recipes,
        srs: scanned.srs,
        scannedCount: scanned.scannedCount,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/specs/:specId/operations/:operationId', (req, res) => {
    try {
      const spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const nextSpec = updateOperationEndpointInSpec(spec, req.params.operationId, req.body ?? {});
      store.saveSpec(nextSpec);
      const freshRecipes = synthesizePrerequisiteRecipes(nextSpec);
      store.saveRecipes(freshRecipes);

      const nextOp = nextSpec.operations.find((o) => o.operationId === req.params.operationId);
      if (nextOp) {
        for (const tc of store.listTestCases(nextSpec.id)) {
          if (tc.operationId === nextOp.operationId) {
            store.upsertTestCase({
              ...tc,
              request: { ...tc.request, method: nextOp.method, path: toTemplatedPath(nextOp.path) },
              updatedAt: new Date().toISOString(),
            });
          }
        }
      }

      const { rawSpec: _omit, ...cleanSpec } = nextSpec;
      res.json({ spec: cleanSpec, recipes: freshRecipes });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/specs/:specId', (req, res) => {
    const updated = store.updateSpec(req.params.specId, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const { rawSpec: _omit, ...cleanSpec } = updated;
    res.json({ spec: cleanSpec });
  });

  router.delete('/specs/:specId', (req, res) => {
    store.deleteSpec(req.params.specId);
    res.json({ deleted: true });
  });

  // 1-Click V2 Sandbox Evolution Clone for instant V1 -> V2 Regression & QA Expert testing
  router.post('/specs/:specId/clone-v2-sandbox', (req, res) => {
    try {
      const v1 = store.getSpec(req.params.specId);
      if (!v1) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }

      const rawBase =
        v1.rawSpec && typeof v1.rawSpec === 'object' && (v1.rawSpec as Record<string, unknown>).paths
          ? (JSON.parse(JSON.stringify(v1.rawSpec)) as Record<string, unknown>)
          : {
              openapi: '3.1.0',
              info: { title: v1.title, version: v1.versionLabel || '1.0' },
              paths: Object.fromEntries(
                v1.operations.map((op) => [
                  op.path,
                  {
                    [op.method.toLowerCase()]: {
                      operationId: op.operationId,
                      summary: op.summary,
                      responses: { '200': { description: 'OK' } },
                    },
                  },
                ]),
              ),
            };

      const pathsObj = (rawBase.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
      const changesSummary: string[] = [];
      let modifiedOpIdForSrs: string | undefined;

      // Change 1 (Breaking Required Field -> real runtime TP evidence on V2 Sandbox):
      const mutatorCandidates: Array<{ pathKey: string; methodKey: string; opDef: Record<string, unknown> }> = [];
      for (const [pathKey, pathItem] of Object.entries(pathsObj)) {
        if (!pathItem || typeof pathItem !== 'object') continue;
        for (const methodKey of ['post', 'put', 'patch']) {
          const opDef = pathItem[methodKey];
          if (opDef && typeof opDef === 'object') {
            mutatorCandidates.push({ pathKey, methodKey, opDef });
          }
        }
      }
      const primaryMutator =
        mutatorCandidates.find((c) => !/\/(login|signin|register|signup|cancel|callback)$/i.test(c.pathKey)) ||
        mutatorCandidates[0];

      if (primaryMutator) {
        const opDef = primaryMutator.opDef;
        const reqBody = (opDef.requestBody ?? {
          required: true,
          content: { 'application/json': { schema: { type: 'object', properties: {}, required: [] } } },
        }) as Record<string, unknown>;
        const content = (reqBody.content ?? {}) as Record<string, Record<string, unknown>>;
        const jsonMedia = (content['application/json'] ?? { schema: { type: 'object', properties: {}, required: [] } }) as Record<string, unknown>;
        const schema = (jsonMedia.schema ?? { type: 'object', properties: {}, required: [] }) as Record<string, unknown>;
        const props = { ...((schema.properties as Record<string, unknown>) ?? {}) };
        const reqList = Array.isArray(schema.required) ? [...(schema.required as string[])] : [];
        if (!props.v2TrackingCode) {
          props.v2TrackingCode = { type: 'string', minLength: 4, maxLength: 40 };
        }
        if (!reqList.includes('v2TrackingCode')) {
          reqList.push('v2TrackingCode');
        }
        schema.type = 'object';
        schema.properties = props;
        schema.required = reqList;
        jsonMedia.schema = schema;
        content['application/json'] = jsonMedia;
        reqBody.required = true;
        reqBody.content = content;
        opDef.requestBody = reqBody;
        const responses = { ...((opDef.responses as Record<string, unknown>) ?? {}) };
        if (!responses['422']) responses['422'] = { description: 'Validation Error' };
        opDef.responses = responses;
        modifiedOpIdForSrs = String(opDef.operationId || '');
        changesSummary.push(
          `[Breaking] ${primaryMutator.methodKey.toUpperCase()} ${primaryMutator.pathKey}: added required field "v2TrackingCode" (4..40 chars)`,
        );
      }

      // Change 2 (Tightened Upper Bound -> demonstrates safe False Positive + BVA impact):
      let tightenedDone = false;
      for (const [pathKey, pathItem] of Object.entries(pathsObj)) {
        if (tightenedDone || !pathItem || typeof pathItem !== 'object') continue;
        for (const methodKey of ['post', 'put', 'patch', 'get']) {
          if (tightenedDone) break;
          const opDef = pathItem[methodKey];
          if (!opDef || typeof opDef !== 'object') continue;
          const isSamePrimary =
            primaryMutator && pathKey === primaryMutator.pathKey && methodKey === primaryMutator.methodKey;
          if (isSamePrimary && mutatorCandidates.length > 1) continue;

          // Check body schema bounds first
          const rb = opDef.requestBody as { content?: Record<string, { schema?: { properties?: Record<string, Record<string, unknown>> } }> } | undefined;
          const bProps = rb?.content?.['application/json']?.schema?.properties;
          if (bProps) {
            for (const [fName, fSchema] of Object.entries(bProps)) {
              if (/email|password|v2TrackingCode/i.test(fName)) continue;
              if (typeof fSchema.maximum === 'number' && fSchema.maximum >= 10) {
                const oldMax = fSchema.maximum;
                const nextMax = Math.max(5, Math.floor(oldMax * 0.7));
                fSchema.maximum = nextMax;
                changesSummary.push(
                  `[Constraint] ${methodKey.toUpperCase()} ${pathKey}: tightened "${fName}" maximum ${oldMax} -> ${nextMax}`,
                );
                tightenedDone = true;
                break;
              }
              if (typeof fSchema.maxLength === 'number' && fSchema.maxLength >= 30) {
                const oldMax = fSchema.maxLength;
                const nextMax = Math.max(15, Math.floor(oldMax * 0.7));
                fSchema.maxLength = nextMax;
                changesSummary.push(
                  `[Constraint] ${methodKey.toUpperCase()} ${pathKey}: tightened "${fName}" maxLength ${oldMax} -> ${nextMax}`,
                );
                tightenedDone = true;
                break;
              }
            }
          }
          // Otherwise check query parameter bounds
          if (!tightenedDone && Array.isArray(opDef.parameters)) {
            for (const p of opDef.parameters as Array<{ name?: string; in?: string; schema?: Record<string, unknown> }>) {
              if (p.in === 'query' && p.schema && typeof p.schema.maximum === 'number' && p.schema.maximum >= 10) {
                const oldMax = p.schema.maximum;
                const nextMax = Math.max(5, Math.floor(oldMax * 0.7));
                p.schema.maximum = nextMax;
                changesSummary.push(
                  `[Constraint] ${methodKey.toUpperCase()} ${pathKey}: tightened query "${p.name}" maximum ${oldMax} -> ${nextMax}`,
                );
                tightenedDone = true;
                break;
              }
            }
          }
        }
      }

      // Change 3 (Added V2 Endpoint -> demonstrates NEW_ENDPOINT_PASS):
      if (!pathsObj['/api/v2/system-status']) {
        pathsObj['/api/v2/system-status'] = {
          get: {
            operationId: 'getV2SystemStatus',
            summary: 'V2 System & Contract Status',
            tags: ['System V2'],
            security: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['status'],
                      properties: { status: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        };
        changesSummary.push('[Added API] GET /api/v2/system-status (getV2SystemStatus)');
      }

      const v2SpecId = `spec_${crypto.randomUUID().slice(0, 8)}`;
      const localPort = req.socket.localPort || 3001;
      const v2BaseUrl = `http://127.0.0.1:${localPort}/api/sandbox/${v2SpecId}`;
      const baseVer = (v1.versionLabel || '1.0').replace(/-v2$/i, '');
      const v2Version = `${baseVer}-v2`;
      const v2Title = `${v1.title.replace(/\s*\(V2\)$/i, '')} (V2)`;

      rawBase.info = {
        ...((rawBase.info as Record<string, unknown>) ?? {}),
        title: v2Title,
        version: v2Version,
      };
      rawBase.servers = [{ url: v2BaseUrl }];
      rawBase.paths = pathsObj;

      const v2Spec = parseOpenApiSpec(rawBase, {
        id: v2SpecId,
        baseUrlOverride: v2BaseUrl,
        versionLabel: v2Version,
      });
      const v2Recipes = synthesizePrerequisiteRecipes(v2Spec);
      store.saveSpec(v2Spec);
      store.saveRecipes(v2Recipes);

      // Evolve attached V1 SRS into V2 SRS if V1 has an SRS bundle so QA Expert demonstrates SRS V1->V2 impact
      const v1SrsBundle = store.getSrsBundleForSpec(v1.id);
      if (v1SrsBundle) {
        const evolvedReqs = v1SrsBundle.srs.requirements.map((r) => {
          const matchesModified =
            modifiedOpIdForSrs &&
            ((r.manualOperationIds ?? []).includes(modifiedOpIdForSrs) ||
              (primaryMutator && r.expectedPathPattern?.toLowerCase() === primaryMutator.pathKey.toLowerCase()));
          return matchesModified
            ? {
                ...r,
                description: `${r.description} [V2 update: requires v2TrackingCode (4..40 chars)]`,
                businessRules: [...r.businessRules, 'V2: require v2TrackingCode field'],
              }
            : r;
        });
        evolvedReqs.push({
          id: `req_${crypto.randomUUID().slice(0, 8)}`,
          code: 'REQ-V2-STATUS',
          title: 'V2 System & Contract Status Endpoint',
          module: 'System V2',
          description: 'GET /api/v2/system-status returns active service status for V2 readiness checks.',
          expectedMethod: 'GET',
          expectedPathPattern: '/api/v2/system-status',
          expectedStatuses: [200],
          businessRules: ['Return 200 OK with status field'],
          priority: 'MEDIUM',
          manualOperationIds: ['getV2SystemStatus'],
          extractionSource: 'STRUCTURED',
        });
        const v2SrsDoc = {
          ...v1SrsBundle.srs,
          id: `srs_${crypto.randomUUID().slice(0, 10)}`,
          specId: v2Spec.id,
          title: `${v2Title} (SRS)`,
          requirements: evolvedReqs,
          importedAt: new Date().toISOString(),
        };
        const v2Rtm = buildSrsToSwaggerRtm(v2SrsDoc, v2Spec, []);
        store.saveSrsDocument(v2SrsDoc, v2Rtm);
      }

      const { rawSpec: _omit, ...cleanSpec } = v2Spec;
      res.json({ spec: cleanSpec, recipes: v2Recipes, changesSummary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Prerequisite Recipes & Live Chain Verification Probe
  router.get('/specs/:specId/recipes', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    let recipes = store.listRecipes(req.params.specId);
    if (recipes.length === 0 && spec && spec.operations.length > 0) {
      recipes = synthesizePrerequisiteRecipes(spec);
      store.saveRecipes(recipes);
    }
    res.json({ recipes });
  });

  router.put('/recipes/:recipeId', (req, res) => {
    const existing = store.getRecipe(req.params.recipeId);
    if (!existing) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }
    const patch = req.body ?? {};
    const updated: PrerequisiteRecipe = {
      ...existing,
      name: typeof patch.name === 'string' ? patch.name : existing.name,
      description: typeof patch.description === 'string' ? patch.description : existing.description,
      steps: Array.isArray(patch.steps) ? patch.steps : existing.steps,
      teardownSteps: Array.isArray(patch.teardownSteps) ? patch.teardownSteps : existing.teardownSteps,
      source: 'MANUAL',
      verifiedStatus: 'UNVERIFIED',
    };
    store.saveRecipes([updated]);

    // Single-point maintenance: refresh dependencyFootprint & validation on all linked tests
    const spec = store.getSpec(existing.specId);
    const linkedTests = store
      .listTestCases(existing.specId)
      .filter((t) => t.operationId === existing.operationId && t.useRecipeSetup);
    for (const tc of linkedTests) {
      const nextTc: TestCase = {
        ...tc,
        setupSteps: updated.steps,
        dependencyFootprint: buildDependencyFootprint(
          { ...tc, setupSteps: updated.steps, teardownSteps: tc.teardownSteps.length ? tc.teardownSteps : updated.teardownSteps },
          spec,
        ),
        updatedAt: new Date().toISOString(),
      };
      const finalTc = spec
        ? validateTestCaseContract(nextTc, spec, updated, { autoFix: false, attachSchemaAssertions: true }).testCase
        : nextTc;
      store.upsertTestCase(finalTc);
    }

    res.json({ recipe: updated });
  });

  router.post('/recipes/:recipeId/verify', async (req, res) => {
    try {
      const recipe = store.getRecipe(req.params.recipeId);
      if (!recipe) {
        res.status(404).json({ error: 'Recipe not found' });
        return;
      }
      const spec = store.getSpec(recipe.specId);
      const targetBaseUrl = req.body?.targetBaseUrl || spec?.baseUrl || 'http://localhost:3001';
      const probe = await verifyPrerequisiteRecipe(recipe, targetBaseUrl);

      const updated: PrerequisiteRecipe = {
        ...recipe,
        verifiedStatus: probe.verified ? 'VERIFIED' : 'FAILED',
        lastVerifiedAt: new Date().toISOString(),
        lastVerifyLog: probe.traces,
      };
      store.saveRecipes([updated]);
      res.json({ recipe: updated, probe });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/specs/:specId/recipes/ai-refine', async (req, res) => {
    try {
      const spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const existing = store.listRecipes(spec.id);
      const base = existing.length > 0 ? existing : synthesizePrerequisiteRecipes(spec);
      const refined = await refineRecipesWithAi(spec, base, buildAiCallOptions());
      const merged = refined.recipes.map((r) => {
        const prev = existing.find((e) => e.operationId === r.operationId);
        return prev && (prev.source === 'MANUAL' || prev.verifiedStatus === 'VERIFIED') ? prev : r;
      });
      store.saveRecipes(merged);
      res.json({ recipes: merged, usedAi: refined.usedAi, note: refined.note });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // SRS Document Import & Requirements Traceability Matrix (SDLC Gate)
  router.get('/srs-examples/:slug', (req, res) => {
    const found = loadBundledSrsExample(String(req.params.slug || ''));
    if (!found) {
      res.status(404).json({ error: 'SRS example file not found.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${found.fileName}"`);
    res.send(found.content);
  });

  router.get('/specs/:specId/srs', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const bundle = store.getSrsBundleForSpec(spec.id);
    const reusable = !bundle ? store.findReusableSrsForTitle(spec.id, spec.title) : undefined;
    if (!bundle) {
      res.json({
        srs: null,
        coverageReport: null,
        reusableSrs: reusable ? { id: reusable.id, title: reusable.title, count: reusable.requirements.length } : null,
      });
      return;
    }
    const freshReport = buildSrsToSwaggerRtm(bundle.srs, spec, store.listTestCases(spec.id));
    store.saveSrsCoverageReport(bundle.srs.id, freshReport);
    res.json({ srs: bundle.srs, coverageReport: freshReport, reusableSrs: null });
  });

  router.post('/specs/:specId/srs/inherit', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const reusable = store.findReusableSrsForTitle(spec.id, spec.title);
    if (!reusable) {
      res.status(404).json({ error: 'No previous SRS found for specifications with matching title.' });
      return;
    }
    const srsDoc = {
      ...reusable,
      id: `srs_${crypto.randomUUID().slice(0, 10)}`,
      specId: spec.id,
      mappingStatus: 'DRAFT' as const,
      lowPresenceConfirmed: false,
      importedAt: new Date().toISOString(),
    };
    const coverageReport = buildSrsToSwaggerRtm(srsDoc, spec, store.listTestCases(spec.id));
    store.saveSrsDocument(srsDoc, coverageReport);
    res.json({ srs: srsDoc, coverageReport });
  });

  router.patch('/specs/:specId/srs/mappings', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const bundle = store.getSrsBundleForSpec(spec.id);
    if (!bundle) {
      res.status(404).json({ error: 'Import an SRS document for this specification first.' });
      return;
    }
    const rawUpdates = Array.isArray(req.body?.updates) ? req.body.updates : [req.body];
    const validOps = new Set(spec.operations.map((o) => o.operationId));

    const nextRequirements = bundle.srs.requirements.map((reqItem) => {
      const upd = rawUpdates.find(
        (u: { requirementId?: string; requirementCode?: string }) =>
          u &&
          ((u.requirementId && u.requirementId === reqItem.id) ||
            (u.requirementCode && u.requirementCode === reqItem.code)),
      ) as
        | {
            operationIds?: string[] | null;
            manualStatus?: 'MISSING_API' | 'NOT_APPLICABLE' | 'AUTO' | null;
            quickRule?: QuickBusinessRuleInput | null;
            clearQuickRules?: boolean;
          }
        | undefined;
      if (!upd) return reqItem;

      let next = { ...reqItem };
      if (upd.manualStatus === 'MISSING_API' || upd.manualStatus === 'NOT_APPLICABLE') {
        next.manualStatus = upd.manualStatus;
        next.manualOperationIds = undefined;
      } else if (upd.manualStatus === 'AUTO') {
        next.manualStatus = undefined;
        next.manualOperationIds = undefined;
      } else if (Array.isArray(upd.operationIds)) {
        const cleanIds = upd.operationIds.filter((id) => validOps.has(id));
        next.manualOperationIds = cleanIds.length > 0 ? cleanIds : undefined;
        next.manualStatus = cleanIds.length === 0 ? 'MISSING_API' : undefined;
      }

      if (upd.clearQuickRules) {
        next.ruleChecks = undefined;
      }
      if (upd.quickRule && upd.quickRule.kind) {
        const builtCheck = buildRuleCheckFromQuickRule(next.code, upd.quickRule);
        next.ruleChecks = [...(next.ruleChecks ?? []), builtCheck];
      }
      return next;
    });

    const nextSrs = {
      ...bundle.srs,
      mappingStatus: 'DRAFT' as const,
      requirements: nextRequirements,
    };
    const freshReport = buildSrsToSwaggerRtm(nextSrs, spec, store.listTestCases(spec.id));
    store.saveSrsDocument(nextSrs, freshReport);
    res.json({ srs: nextSrs, coverageReport: freshReport });
  });

  router.post('/specs/:specId/srs', async (req, res) => {
    try {
      const spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const { rawContent, title, template } = req.body ?? {};
      let resolvedTitle = typeof title === 'string' && title.trim() ? title.trim() : `${spec.title} — SRS`;
      let resolvedContent = typeof rawContent === 'string' ? rawContent : '';

      if (!resolvedContent.trim() && (template === 'minishop' || template === 'commerce')) {
        const bundled = loadBundledSrsTemplate(template);
        resolvedTitle = bundled.title;
        resolvedContent = bundled.content;
      }
      if (!resolvedContent.trim()) {
        res.status(400).json({ error: 'Provide SRS Markdown/JSON text or select a bundled SRS template.' });
        return;
      }

      const extracted = await extractSrsRequirements(resolvedContent, spec, buildAiCallOptions());
      const srsDoc = {
        id: `srs_${crypto.randomUUID().slice(0, 10)}`,
        specId: spec.id,
        title: resolvedTitle,
        rawContent: resolvedContent,
        mappingStatus: 'DRAFT' as const,
        requirements: extracted.requirements,
        importedAt: new Date().toISOString(),
      };
      const coverageReport = buildSrsToSwaggerRtm(srsDoc, spec, store.listTestCases(spec.id));
      store.saveSrsDocument(srsDoc, coverageReport);

      res.json({ srs: srsDoc, coverageReport, usedAi: extracted.usedAi });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/specs/:specId/srs/approve', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const bundle = store.getSrsBundleForSpec(spec.id);
    if (!bundle) {
      res.status(404).json({ error: 'Import an SRS document for this specification first.' });
      return;
    }
    const preReport = buildSrsToSwaggerRtm(bundle.srs, spec, store.listTestCases(spec.id));
    if ((preReport.needsReviewCount ?? 0) > 0) {
      res.status(400).json({
        error: `Cannot approve RTM while ${preReport.needsReviewCount} requirement(s) are in NEEDS_REVIEW. Assign an endpoint or mark Missing API / N/A first.`,
      });
      return;
    }
    const applicable = preReport.applicableRequirements ?? preReport.totalRequirements;
    const presentCount = preReport.coveredCount + preReport.ruleGapCount;
    if (applicable > 0 && presentCount === 0) {
      res.status(400).json({
        error:
          '0% of applicable SRS requirements match this OpenAPI/Swagger specification. Verify that you selected the right SRS for this API.',
      });
      return;
    }
    const confirmLowPresence = Boolean(req.body?.confirmLowPresence);
    if (applicable > 0 && preReport.endpointPresencePct < 50 && !confirmLowPresence) {
      res.status(400).json({
        error: `Low Swagger endpoint presence (${preReport.endpointPresencePct}%). Confirm partial Sprint implementation before approving RTM.`,
        requiresLowPresenceConfirmation: true,
      });
      return;
    }

    const approved = store.approveSrsMapping(spec.id, confirmLowPresence);
    if (!approved) {
      res.status(404).json({ error: 'Import an SRS document for this specification first.' });
      return;
    }
    const freshReport = buildSrsToSwaggerRtm(approved.srs, spec, store.listTestCases(spec.id));
    store.saveSrsCoverageReport(approved.srs.id, freshReport);
    res.json({ srs: approved.srs, coverageReport: freshReport });
  });

  router.post('/specs/:specId/srs/generate-gap-tests', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const bundle = store.getSrsBundleForSpec(spec.id);
    if (!bundle) {
      res.status(404).json({ error: 'Import an SRS document for this specification first.' });
      return;
    }
    let recipes = store.listRecipes(spec.id);
    if (recipes.length === 0 && spec.operations.length > 0) {
      recipes = synthesizePrerequisiteRecipes(spec);
      store.saveRecipes(recipes);
    }
    const existingTests = store.listTestCases(spec.id);
    const { addedTests, updatedExisting } = synthesizeGapTestsFromRtm(
      spec,
      recipes,
      bundle.srs,
      existingTests,
    );
    store.transaction(() => {
      for (const tc of updatedExisting) store.upsertTestCase(tc);
      for (const tc of addedTests) store.upsertTestCase(tc);
    });
    const nextTests = store.listTestCases(spec.id);
    const coverageReport = buildSrsToSwaggerRtm(bundle.srs, spec, nextTests);
    store.saveSrsCoverageReport(bundle.srs.id, coverageReport);

    res.json({
      addedCount: addedTests.length,
      testCases: nextTests,
      coverageReport,
    });
  });

  // ISTQB Obligation Coverage & QA Senior Review (SKILL.md)
  router.get('/specs/:specId/istqb-coverage', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const includeExtendedIstqb = req.query.extended !== 'false';
    const opId =
      typeof req.query.operationId === 'string' && req.query.operationId.trim() && req.query.operationId !== 'ALL'
        ? req.query.operationId.trim()
        : undefined;
    const report = computeIstqbObligationCoverage(spec, store.listTestCases(spec.id), {
      includeExtendedIstqb,
      operationIds: opId ? [opId] : undefined,
    });
    res.json({ report });
  });

  router.post('/specs/:specId/tests/senior-review', async (req, res) => {
    try {
      const spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const opId =
        typeof req.body?.operationId === 'string' && req.body.operationId.trim() && req.body.operationId !== 'ALL'
          ? req.body.operationId.trim()
          : undefined;
      const lang = req.body?.lang === 'vi' ? 'vi' : 'en';
      const srsBundle = store.getSrsBundleForSpec(spec.id);
      const tests = store.listTestCases(spec.id);
      const freshRtm = srsBundle ? buildSrsToSwaggerRtm(srsBundle.srs, spec, tests) : undefined;
      const review = await reviewTestSuiteWithSeniorSkill(
        spec,
        tests,
        freshRtm,
        {
          ...buildAiCallOptions(),
          operationIds: opId ? [opId] : undefined,
          lang,
        },
      );
      res.json({ review });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 1: GENERATE & Stage 2: VALIDATE Test Cases
  router.get('/specs/:specId/tests', (req, res) => {
    res.json({ testCases: store.listTestCases(req.params.specId) });
  });

  router.post('/specs/:specId/tests/generate', async (req, res) => {
    try {
      let spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const { mode, operationIds, preserveExistingAi, forceRefreshAi, includeExtendedIstqb } = req.body ?? {};
      const extIstqb = Boolean(includeExtendedIstqb);
      const latestSrs = store.getLatestSrsForSpec(spec.id);
      if (Array.isArray(operationIds) && !operationIds.length) {
        res.status(400).json({ error: 'Select at least one operation.' });
        return;
      }
      const keepAi = Boolean(preserveExistingAi);
      const existingRecipes = store.listRecipes(spec.id);
      let recipes = existingRecipes;
      const aiOpts = { ...buildAiCallOptions(), forceRefreshAi: Boolean(forceRefreshAi) };
      const hasAi = aiOpts.apiKeys.length > 0 || Boolean(aiOpts.openAiBaseUrl);
      if (mode === 'AI_ONLY' && !hasAi) {
        res.status(400).json({ error: 'AI_ONLY requires an AI provider.' });
        return;
      }

      if (!Array.isArray(operationIds) && spec.rawSpec && (spec.rawSpec.openapi || spec.rawSpec.swagger)) {
        spec = parseOpenApiSpec(spec.rawSpec, {
          id: spec.id,
          sourceUrl: spec.sourceUrl,
          baseUrlOverride: spec.baseUrl,
          versionLabel: spec.versionLabel,
        });
        store.saveSpec(spec);

        const existingMap = new Map(existingRecipes.map((r) => [r.operationId, r]));
        let freshRecipes = synthesizePrerequisiteRecipes(spec);
        if ((mode || 'HYBRID') !== 'SCHEMA_ONLY' && hasAi) {
          const aiRefined = await refineRecipesWithAi(spec, freshRecipes, aiOpts);
          freshRecipes = aiRefined.recipes;
        }
        const mergedRecipes = freshRecipes.map((fresh) => {
          const prev = existingMap.get(fresh.operationId);
          return prev && (prev.source === 'MANUAL' || prev.verifiedStatus === 'VERIFIED') ? prev : fresh;
        });
        store.saveRecipes(mergedRecipes);
        recipes = mergedRecipes;
      } else if (recipes.length === 0 && spec.operations.length > 0) {
        recipes = synthesizePrerequisiteRecipes(spec);
        store.saveRecipes(recipes);
      }

      const targetOpIds = Array.isArray(operationIds) ? operationIds : undefined;

      if (keepAi && (mode || 'HYBRID') !== 'AI_ONLY') {
        const existingTests = store.listTestCases(spec.id);
        const opsWithAi = new Set(
          existingTests
            .filter((t) => t.source === 'AI' || t.source === 'HYBRID')
            .map((t) => t.operationId),
        );
        const schemaOnlyTests = generateSchemaTestCases(spec, recipes, targetOpIds, {
          includeExtendedIstqb: extIstqb,
        });
        const candidateOpsForAi = (targetOpIds ?? spec.operations.map((o) => o.operationId)).filter(
          (opId) => !opsWithAi.has(opId),
        );

        let newAiTests: TestCase[] = [];
        let usedAi = false;
        let aiNote = `Refreshed ${schemaOnlyTests.length} validated Schema-Rule tests and preserved existing AI/Approved/Manual tests.`;

        if ((mode || 'HYBRID') === 'HYBRID' && hasAi && candidateOpsForAi.length > 0) {
          const aiRes = await generateHybridTestSuite(spec, recipes, {
            ...aiOpts,
            mode: 'HYBRID',
            operationIds: candidateOpsForAi,
            includeExtendedIstqb: extIstqb,
            srsRequirements: latestSrs?.requirements,
            deduplicateAgainstSchema: req.body?.deduplicate !== false,
          });
          newAiTests = aiRes.testCases.filter((t) => t.source === 'AI' || t.source === 'HYBRID');
          usedAi = aiRes.usedAi;
          aiNote = aiRes.aiNote || aiNote;
        }

        const taggedKeepTests = latestSrs
          ? tagTestCasesWithSrsRequirements(latestSrs, spec, [...schemaOnlyTests, ...newAiTests])
          : [...schemaOnlyTests, ...newAiTests];
        store.replaceGeneratedTests(spec.id, taggedKeepTests, targetOpIds, true);

        res.json({
          testCases: store.listTestCases(spec.id),
          recipes,
          usedAi,
          aiNote,
        });
        return;
      }

      const result = await generateHybridTestSuite(spec, recipes, {
        ...aiOpts,
        mode: mode || 'HYBRID',
        operationIds: targetOpIds,
        includeExtendedIstqb: extIstqb,
        srsRequirements: latestSrs?.requirements,
        deduplicateAgainstSchema: req.body?.deduplicate !== false,
      });

      const failed = new Set(result.failedOperationIds);
      const retained = store.listTestCases(spec.id).filter(tc =>
        failed.has(tc.operationId) && (tc.source === 'AI' || tc.source === 'HYBRID'),
      );
      const taggedAll = latestSrs
        ? tagTestCasesWithSrsRequirements(latestSrs, spec, [...result.testCases, ...retained])
        : [...result.testCases, ...retained];
      store.transaction(() => store.replaceGeneratedTests(spec.id, taggedAll, targetOpIds, false));

      res.json({
        testCases: store.listTestCases(spec.id),
        recipes,
        usedAi: result.usedAi,
        aiNote: retained.length ? `${result.aiNote} Retained ${retained.length} previous AI tests.` : result.aiNote,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 2: Pre-Execution Contract & DAG Validation Gate
  router.post('/specs/:specId/tests/validate', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const autoFix = Boolean(req.body?.autoFix);
    const recipes = store.listRecipes(spec.id);
    const tests = store.listTestCases(spec.id);
    const validated = validateSuiteContracts(tests, spec, recipes, {
      autoFix,
      attachSchemaAssertions: true,
    });
    for (const tc of validated.testCases) {
      store.upsertTestCase(tc);
    }
    res.json({
      summary: validated.summary,
      testCases: store.listTestCases(spec.id),
    });
  });

  // Stage 4 Lifecycle Governance: Approve & Lock Validated Tests
  router.post('/specs/:specId/tests/approve', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const testCaseIds = Array.isArray(req.body?.testCaseIds) ? (req.body.testCaseIds as string[]) : undefined;
    const updated = store.approveTestCases(spec.id, testCaseIds);
    res.json({
      approvedCount: updated.filter((t) => t.lifecycleStatus === 'APPROVED').length,
      testCases: updated,
    });
  });

  router.post('/specs/:specId/tests', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const body = req.body ?? {};
    const now = new Date().toISOString();
    const opId = String(body.operationId || spec.operations[0]?.operationId || 'customOp');
    const op = spec.operations.find((o) => o.operationId === opId);
    const recipes = store.listRecipes(spec.id);
    const recipe = recipes.find((r) => r.operationId === opId);

    const partial = {
      operationId: opId,
      recipeId: body.recipeId ?? recipe?.id,
      useRecipeSetup: body.useRecipeSetup ?? false,
      title: String(body.title || 'Custom Test Case'),
      description: String(body.description || ''),
      category: (body.category || 'POSITIVE') as TestCase['category'],
      setupSteps: Array.isArray(body.setupSteps) ? body.setupSteps : [],
      request: body.request || { method: 'GET', path: '/' },
      assertions: Array.isArray(body.assertions)
        ? body.assertions
        : [{ id: 'asrt_1', type: 'STATUS_CODE' as const, expected: 200, description: 'HTTP 200' }],
      teardownSteps: Array.isArray(body.teardownSteps) ? body.teardownSteps : [],
      source: 'MANUAL' as const,
    };
    const rawTc: TestCase = {
      ...partial,
      id: `tc_${crypto.randomUUID().slice(0, 10)}`,
      specId: spec.id,
      stableId:
        typeof body.stableId === 'string' && body.stableId.trim()
          ? body.stableId.trim()
          : `TC-${partial.operationId}-MAN-${Date.now().toString().slice(-4)}`,
      variant: body.variant || 'V1_ORIGINAL',
      enabled: body.enabled ?? true,
      dependencyFootprint: buildDependencyFootprint(partial, spec),
      operationSchemaHash: op ? computeOperationSchemaHash(op) : undefined,
      lifecycleStatus: 'DRAFT',
      createdAt: now,
      updatedAt: now,
    };
    const { testCase: tc } = validateTestCaseContract(rawTc, spec, recipe, {
      autoFix: false,
      attachSchemaAssertions: false,
    });
    store.upsertTestCase(tc);
    res.json({ testCase: tc });
  });

  router.put('/tests/:testId', (req, res) => {
    const existing = store.getTestCase(req.params.testId);
    if (!existing) {
      res.status(404).json({ error: 'Test case not found' });
      return;
    }
    const spec = store.getSpec(existing.specId);
    const patch = req.body ?? {};
    let next: TestCase = {
      ...existing,
      ...patch,
      id: existing.id,
      specId: existing.specId,
      stableId: typeof patch.stableId === 'string' && patch.stableId.trim() ? patch.stableId.trim() : existing.stableId,
      updatedAt: new Date().toISOString(),
    };
    next.dependencyFootprint = buildDependencyFootprint(next, spec);
    if (spec) {
      const recipe = store.listRecipes(spec.id).find((r) => r.operationId === next.operationId);
      next = validateTestCaseContract(next, spec, recipe, {
        autoFix: false,
        attachSchemaAssertions: false,
      }).testCase;
    }
    store.upsertTestCase(next);
    res.json({ testCase: next });
  });

  router.delete('/tests/:testId', (req, res) => {
    store.deleteTestCase(req.params.testId);
    res.json({ deleted: true });
  });

  // Stage 3 Playwright Code Inspection, Single/Operation .spec.ts Download & Project ZIP Export
  const makeSingleTestPlaywrightHandler = (defaultFormat: 'readable' | 'runner') => (req: Request, res: Response) => {
    const tc = store.getTestCase(String(req.params.testId));
    if (!tc) {
      res.status(404).json({ error: 'Test case not found' });
      return;
    }
    const spec = store.getSpec(tc.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const recipes = store.listRecipes(spec.id);
    const recipe = recipes.find((r) => r.operationId === tc.operationId);
    const format =
      req.query.format === 'runner'
        ? 'runner'
        : req.query.format === 'readable'
          ? 'readable'
          : defaultFormat;
    const code =
      format === 'runner'
        ? compileTestCasePlaywrightCode(tc, spec, recipe)
        : compileReadablePlaywrightSpec(spec, [tc], recipes, tc.stableId);
    const fileName = `${tc.stableId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.spec.ts`;

    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(code);
      return;
    }
    res.json({ fileName, format, code });
  };

  router.get('/tests/:testId/playwright-code', makeSingleTestPlaywrightHandler('runner'));
  router.get('/tests/:testId/playwright', makeSingleTestPlaywrightHandler('readable'));

  router.get('/specs/:specId/operations/:operationId/playwright', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const opId = req.params.operationId;
    const opTests = store.listTestCases(spec.id).filter((t) => t.operationId === opId);
    if (opTests.length === 0) {
      res.status(404).json({ error: `No test cases found for operation ${opId}` });
      return;
    }
    const recipes = store.listRecipes(spec.id);
    const code = compileReadablePlaywrightSpec(spec, opTests, recipes, opId);
    const fileName = `${opId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.api.spec.ts`;

    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(code);
      return;
    }
    res.json({ fileName, operationId: opId, testCount: opTests.length, code });
  });

  router.get('/specs/:specId/playwright/export', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const opId = typeof req.query.operationId === 'string' && req.query.operationId.trim()
      ? req.query.operationId.trim()
      : undefined;
    const tests = store.listTestCases(spec.id);
    if (opId && !tests.some((t) => t.enabled !== false && t.operationId === opId)) {
      res.status(404).json({ error: `No enabled test cases found for operation ${opId}` });
      return;
    }
    const recipes = store.listRecipes(spec.id);
    const zipBuf = exportPlaywrightSuiteZip(spec, tests, recipes, {
      filterOperationIds: opId ? [opId] : undefined,
    });
    const zipSlug = opId ? `${spec.id}-${opId.replace(/[^a-zA-Z0-9_-]+/g, '_')}` : spec.id;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="playwright-api-suite-${zipSlug}.zip"`,
    );
    res.send(zipBuf);
  });

  // Export & Import JSON Test Suite for 6-member Git teamwork
  router.get('/specs/:specId/tests/export', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      specTitle: spec.title,
      versionLabel: spec.versionLabel,
      recipes: store.listRecipes(spec.id),
      testCases: store.listTestCases(spec.id),
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="test-suite-${spec.id}.json"`,
    );
    res.send(JSON.stringify(payload, null, 2));
  });

  router.post('/specs/:specId/tests/import', (req, res) => {
    const spec = store.getSpec(req.params.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }
    const incomingTests = Array.isArray(req.body?.testCases) ? (req.body.testCases as TestCase[]) : [];
    const normalized = incomingTests.map((t) => {
      const withArrays: TestCase = {
        ...t,
        setupSteps: Array.isArray(t.setupSteps) ? t.setupSteps : [],
        teardownSteps: Array.isArray(t.teardownSteps) ? t.teardownSteps : [],
        assertions: Array.isArray(t.assertions) ? t.assertions : [],
      };
      return {
        ...withArrays,
        dependencyFootprint: t.dependencyFootprint || buildDependencyFootprint(withArrays, spec),
      };
    });
    const count = store.importTestSuiteByStableId(spec.id, normalized);
    res.json({ importedCount: count, testCases: store.listTestCases(spec.id) });
  });

  // Stage 3: EXECUTE (Defaults to @playwright/test APIRequestContext Engine!)
  router.post('/specs/:specId/runs', async (req, res) => {
    try {
      const spec = store.getSpec(req.params.specId);
      if (!spec) {
        res.status(404).json({ error: 'Spec not found' });
        return;
      }
      const { targetBaseUrl, testCaseIds, operationIds, engine } = req.body ?? {};
      let target: string;
      try {
        target = normalizeTargetBaseUrl(targetBaseUrl?.trim() || spec.baseUrl);
      } catch {
        res.status(400).json({ error: 'Enter an HTTP(S) API base URL without credentials, query parameters or fragments.' });
        return;
      }
      const selectedEngine = engine === 'IN_PROCESS' ? 'IN_PROCESS' : 'PLAYWRIGHT';

      let tests = store.listTestCases(spec.id);
      if (Array.isArray(testCaseIds)) {
        if (testCaseIds.length === 0) {
          res.status(400).json({ error: 'Select at least one test case to execute.' });
          return;
        }
        const set = new Set(testCaseIds);
        tests = tests.filter((t) => set.has(t.id));
      } else if (Array.isArray(operationIds)) {
        if (operationIds.length === 0) {
          res.status(400).json({ error: 'Select at least one operation to execute.' });
          return;
        }
        const opSet = new Set(operationIds);
        tests = tests.filter((t) => opSet.has(t.operationId));
      }

      let recipes = store.listRecipes(spec.id);
      if (recipes.length === 0 && spec.operations.length > 0) {
        recipes = synthesizePrerequisiteRecipes(spec);
        store.saveRecipes(recipes);
      }

      if (selectedEngine === 'PLAYWRIGHT') {
        const { run, results, htmlReportDir } = await executeTestSuiteWithPlaywright(
          spec,
          tests,
          recipes,
          { targetBaseUrl: target },
        );
        store.transaction(() => store.saveTestRun(run, results, htmlReportDir, { spec, tests, recipes }));
        res.json({ run, results });
        return;
      }

      const { run, results } = await executeTestSuite(spec, tests, recipes, {
        targetBaseUrl: target,
      });
      run.executionEngine = 'IN_PROCESS';
      store.transaction(() => store.saveTestRun(run, results, undefined, { spec, tests, recipes }));
      res.json({ run, results });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/specs/:specId/runs', (req, res) => {
    res.json({ runs: store.listTestRuns(req.params.specId) });
  });

  router.get('/runs/:runId', (req, res) => {
    const bundle = store.getTestRunWithResults(req.params.runId);
    if (!bundle) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json(bundle);
  });

  // Official Playwright HTML Report Viewer per Run
  const servePlaywrightReport = (runId: string, relPath: string, res: Parameters<Parameters<Router['get']>[1]>[1]) => {
    const reportRoot = store.getPlaywrightReportPath(runId);
    if (!reportRoot || !fs.existsSync(reportRoot)) {
      res.status(404).json({ error: 'Playwright HTML report not available for this run.' });
      return;
    }
    const cleanRel = (relPath || 'index.html').replace(/^\/+/, '');
    const targetFile = path.resolve(reportRoot, cleanRel);
    const resolvedRoot = path.resolve(reportRoot);
    if (!targetFile.startsWith(resolvedRoot) || !fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      res.status(404).json({ error: 'Playwright report asset not found.' });
      return;
    }
    res.setHeader('Content-Type', mimeTypeForAsset(targetFile));
    res.sendFile(targetFile);
  };

  router.get('/runs/:runId/playwright-report', (req, res) => {
    res.redirect(`/api/runs/${encodeURIComponent(req.params.runId)}/playwright-report/index.html`);
  });

  router.get('/runs/:runId/playwright-report/{*assetPath}', (req, res) => {
    const raw = (req.params as Record<string, string | string[]>).assetPath;
    const rel = Array.isArray(raw) ? raw.join('/') : String(raw || 'index.html');
    servePlaywrightReport(req.params.runId, rel, res);
  });

  router.get('/runs/:runId/export/:format', (req, res) => {
    const bundle = store.getTestRunWithResults(req.params.runId);
    if (!bundle) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    const spec = store.getSpec(bundle.run.specId);
    if (!spec) {
      res.status(404).json({ error: 'Spec not found' });
      return;
    }

    const fmt = req.params.format.toLowerCase();
    const lang = req.query.lang === 'vi' ? 'vi' : 'en';
    if (fmt === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="evidence-${bundle.run.id}.html"`);
      res.send(exportStandaloneHtmlReport(spec, bundle.run, bundle.results));
      return;
    }
    if (fmt === 'xlsx') {
      const testCases = store.listTestCases(spec.id);
      const srsBundle = store.getSrsBundleForSpec(spec.id);
      const srsReport = srsBundle ? buildSrsToSwaggerRtm(srsBundle.srs, spec, testCases) : undefined;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="evidence-${bundle.run.id}-${lang}.xlsx"`);
      res.send(exportExcelReport(spec, bundle.run, bundle.results, lang, testCases, srsReport));
      return;
    }
    if (fmt === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="evidence-${bundle.run.id}-${lang}.csv"`);
      res.send(exportCsvReport(spec, bundle.run, bundle.results, lang));
      return;
    }
    if (fmt === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="evidence-${bundle.run.id}.md"`);
      res.send(exportMarkdownReport(spec, bundle.run, bundle.results));
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="evidence-${bundle.run.id}.json"`);
    res.send(JSON.stringify(bundle, null, 2));
  });

  router.post('/maintain/analyze-diff', (req, res) => {
    const { baseSpecId, targetSpecId } = req.body ?? {};
    if (!baseSpecId || !targetSpecId) {
      res.status(400).json({ error: 'baseSpecId and targetSpecId are required.' });
      return;
    }
    const baseSpec = store.getSpec(String(baseSpecId));
    const targetSpec = store.getSpec(String(targetSpecId));
    if (!baseSpec || !targetSpec) {
      res.status(404).json({ error: 'Base or Target specification not found.' });
      return;
    }
    const baseTests = store.listTestCases(baseSpec.id);
    const analysis = analyzeMaintenanceImpact(baseSpec, targetSpec, baseTests);
    res.json(analysis);
  });

  const activeRegressions = new Set<string>();
  const sendRegressionError = (res: Response, error: unknown) => {
    res.status(error instanceof RegressionError ? error.status : 500)
      .json({ error: error instanceof Error ? error.message : String(error) });
  };
  const forecastFor = (req: Request) => {
    const snapshot = store.getForecast(String(req.params.forecastId));
    if (!snapshot) throw new RegressionError('Forecast not found.', 404);
    return snapshot;
  };
  const regressionFor = (id: string) => {
    const state = store.getRegression(id);
    if (!state) throw new RegressionError('Run the original suite on the target first.', 409);
    return state;
  };
  const withRegressionMutation = (action: (req: Request, res: Response,
    snapshot: ReturnType<typeof forecastFor>) => unknown) => async (req: Request, res: Response) => {
    const id = String(req.params.forecastId);
    if (activeRegressions.has(id)) {
      sendRegressionError(res, new RegressionError('This forecast already has an operation in progress.', 409));
      return;
    }
    activeRegressions.add(id);
    try {
      await action(req, res, forecastFor(req));
    } catch (error) {
      sendRegressionError(res, error);
    } finally {
      activeRegressions.delete(id);
    }
  };

  router.post('/maintain/forecast-analysis', (req, res) => {
    try {
      res.json(analyzeRegression(store, req.body?.baselineId, req.body?.targetSpecId));
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.post('/maintain/forecasts', (req, res) => {
    try {
      res.status(201).json({ forecast: lockForecast(store, req.body ?? {}) });
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.get('/maintain/forecasts', (_req, res) => {
    res.json({ forecasts: store.listForecasts() });
  });

  router.get('/maintain/forecasts/:forecastId', (req, res) => {
    try {
      const { forecast } = forecastFor(req);
      const state = store.getRegression(forecast.id);
      res.json({ forecast, comparison: state?.comparison,
        preview: state?.preview && { id: state.preview.id, plan: state.preview.plan },
        applied: Boolean(state?.appliedPreviewId) });
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.get('/maintain/forecasts/:forecastId/export', (req, res) => {
    try {
      const { forecast } = forecastFor(req);
      res.attachment(`forecast-${forecast.id}.json`).json(forecast);
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.post('/maintain/forecasts/:forecastId/probe', withRegressionMutation(async (req, res, snapshot) => {
    res.json({ comparison: await probeTarget(store, snapshot, req.body?.targetBaseUrl) });
  }));

  router.post('/maintain/forecasts/:forecastId/preview', withRegressionMutation((_req, res, snapshot) => {
    const { id, plan } = previewAdaptation(store, snapshot, regressionFor(snapshot.forecast.id));
    res.json({ preview: { id, plan } });
  }));

  router.post('/maintain/forecasts/:forecastId/apply', withRegressionMutation((req, res, snapshot) => {
    applyAdaptation(store, snapshot, regressionFor(snapshot.forecast.id), req.body?.previewId);
    res.json({ applied: true });
  }));

  router.post('/maintain/forecasts/:forecastId/run', withRegressionMutation(async (_req, res, snapshot) => {
    res.json({ comparison: await runAdaptation(store, snapshot, regressionFor(snapshot.forecast.id)) });
  }));

  router.post('/maintain/forecasts/:forecastId/expert-advisory', async (req, res) => {
    try {
      const snapshot = forecastFor(req);
      const state = store.getRegression(snapshot.forecast.id);
      const lang = req.body?.lang === 'vi' ? 'vi' : 'en';
      const baseSrs = store.getSrsBundleForSpec(snapshot.forecast.baseSpecId)?.srs ?? null;
      const targetSrs = store.getSrsBundleForSpec(snapshot.forecast.targetSpecId)?.srs ?? null;
      const advisory = await generateExpertImpactAdvisory(
        snapshot,
        state?.comparison,
        {
          ...buildAiCallOptions(),
          lang,
          baseSrs,
          targetSrs,
        },
      );
      res.json({ advisory });
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.get('/maintain/forecasts/:forecastId/report', (req, res) => {
    try {
      const { forecast } = forecastFor(req);
      const { comparison } = regressionFor(forecast.id);
      const name = `regression-${forecast.id}`;
      if (req.query.format === 'md') {
        res.attachment(`${name}.md`).type('text/plain').send(regressionMarkdown(forecast, comparison));
      } else if (req.query.format === 'html') {
        res.attachment(`${name}.html`).type('html').send(regressionHtml(forecast, comparison));
      } else {
        res.attachment(`${name}.json`).json({ forecast, comparison });
      }
    } catch (error) {
      sendRegressionError(res, error);
    }
  });

  router.post('/maintain/heal-to-target', (req, res) => {
    try {
      const { baseSpecId, targetSpecId } = req.body ?? {};
      if (!baseSpecId || !targetSpecId) {
        res.status(400).json({ error: 'baseSpecId and targetSpecId are required.' });
        return;
      }
      const baseSpec = store.getSpec(String(baseSpecId));
      const targetSpec = store.getSpec(String(targetSpecId));
      if (!baseSpec || !targetSpec) {
        res.status(404).json({ error: 'Base or Target specification not found.' });
        return;
      }
      const healed = healSuiteToTargetSpec(store, baseSpec, targetSpec);
      res.json(healed);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Baseline evidence
  router.get('/baselines', (req, res) => {
    const specId = typeof req.query.specId === 'string' ? req.query.specId : undefined;
    res.json({ baselines: store.listBaselines(specId) });
  });

  router.post('/baselines', (req, res) => {
    try {
      const { specId, runId, name, notes } = req.body ?? {};
      if (!specId || !runId) {
        res.status(400).json({ error: 'specId and runId are required to lock a baseline.' });
        return;
      }
      const baseline = store.lockBaseline({
        specId,
        runId,
        name: name || 'Baseline snapshot',
        notes,
      });
      res.json({ baseline });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/baselines/:baselineId/export', (req, res) => {
    const bl = store.getBaseline(req.params.baselineId);
    if (!bl) {
      res.status(404).json({ error: 'Baseline not found' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.attachment(`baseline-${bl.id}.json`);
    res.send(JSON.stringify(bl, null, 2));
  });

  return router;
}
