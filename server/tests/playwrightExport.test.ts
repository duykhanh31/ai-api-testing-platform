import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import express from 'express';
import { createApp } from '../src/app.ts';
import { PlatformStore } from '../src/db/sqlite.ts';
import { compileReadablePlaywrightSpec, compileTestCasePlaywrightCode } from '../src/services/playwrightCompiler.ts';
import { parseOpenApiSpec } from '../src/services/openapiParser.ts';
import { executeTestSuite } from '../src/services/testRunner.ts';
import { generateSchemaTestCases, synthesizePrerequisiteRecipes } from '../src/services/testGenerator.ts';

function extractZipToDir(zip: Buffer, destDir: string): void {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  assert.ok(end >= 0, 'Missing ZIP central directory');
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const method = zip.readUInt16LE(offset + 10);
    const compressed = zip.readUInt32LE(offset + 20);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const entryName = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;
    if (entryName.endsWith('/')) continue;
    const localNameLen = zip.readUInt16LE(localOffset + 26);
    const localExtraLen = zip.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    const raw = zip.subarray(start, start + compressed);
    const content = method === 0 ? raw : zlib.inflateRawSync(raw);
    const outPath = path.join(destDir, entryName);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
  }
}

const EXPORT_SPEC = {
  openapi: '3.1.0',
  info: { title: 'Local Playwright Export Lab', version: '1.0.0' },
  paths: {
    '/api/v1/customers': {
      post: {
        operationId: 'createCustomer',
        summary: 'Create Customer',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email'],
                properties: {
                  name: { type: 'string', minLength: 2 },
                  email: { type: 'string', format: 'email' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['customerId', 'name'],
                  properties: {
                    customerId: { type: 'string', format: 'uuid' },
                    name: { type: 'string' },
                  },
                },
              },
            },
          },
          '422': { description: 'Validation error' },
        },
      },
    },
    '/api/v1/customers/{customerId}': {
      get: {
        operationId: 'getCustomer',
        summary: 'Get Customer',
        parameters: [{ name: 'customerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['customerId', 'name'],
                  properties: {
                    customerId: { type: 'string', format: 'uuid' },
                    name: { type: 'string' },
                  },
                },
              },
            },
          },
          '404': { description: 'Not found' },
          '422': { description: 'Invalid UUID' },
        },
      },
    },
  },
};

describe('ST-03: Local Maintainable Playwright Script (.spec.ts) & Per-API Mini-ZIP Export', () => {
  it('compiles idiomatic standalone .spec.ts scripts and executes downloaded file directly via Playwright CLI', async () => {
    const customers = new Map<string, { customerId: string; name: string }>();
    const targetApp = express();
    targetApp.use(express.json());
    targetApp.post('/api/v1/customers', (req, res) => {
      if (!req.body?.name || typeof req.body.name !== 'string' || req.body.name.length < 2 || !String(req.body?.email || '').includes('@')) {
        return res.status(422).json({ error: 'Invalid customer' });
      }
      const customerId = '11111111-1111-4111-8111-111111111111';
      customers.set(customerId, { customerId, name: req.body.name });
      return res.status(201).json({ customerId, name: req.body.name });
    });
    targetApp.get('/api/v1/customers/:id', (req, res) => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
        return res.status(422).json({ error: 'Invalid UUID' });
      }
      const found = customers.get(req.params.id);
      if (!found) return res.status(404).json({ error: 'Not found' });
      return res.json(found);
    });

    const targetServer = http.createServer(targetApp);
    let targetUrl = '';
    await new Promise<void>((r) =>
      targetServer.listen(0, '127.0.0.1', () => {
        const addr = targetServer.address();
        if (addr && typeof addr === 'object') targetUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    const store = new PlatformStore(':memory:');
    const apiServer = http.createServer(createApp(store));
    let apiUrl = '';
    await new Promise<void>((r) =>
      apiServer.listen(0, '127.0.0.1', () => {
        const addr = apiServer.address();
        if (addr && typeof addr === 'object') apiUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    const tmpRoot = path.join(repoRoot, 'playwright-suite', '.tmp-runs');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const tmpDir = fs.mkdtempSync(path.join(tmpRoot, 'pw-standalone-'));
    try {
      const parsedSpec = parseOpenApiSpec(JSON.stringify(EXPORT_SPEC), { baseUrlOverride: targetUrl });
      const recipes = synthesizePrerequisiteRecipes(parsedSpec);
      const tests = generateSchemaTestCases(parsedSpec, recipes);
      const getCustTests = tests.filter((t) => t.operationId === 'getCustomer');

      const readableCode = compileReadablePlaywrightSpec(parsedSpec, getCustTests, recipes, 'getCustomer');
      assert.ok(readableCode.includes("import { test, expect } from '@playwright/test'"));
      assert.ok(!readableCode.includes('apiRuntime'), 'Standalone script must not depend on internal apiRuntime helper');
      assert.ok(readableCode.includes('test.step('));

      // Verify HTTP download endpoints (single test .spec.ts, single operation .spec.ts, and single operation .zip)
      const imp = await fetch(`${apiUrl}/api/specs/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: JSON.stringify(EXPORT_SPEC), baseUrlOverride: targetUrl }),
      });
      const { spec } = (await imp.json()) as { spec: { id: string } };
      const gen = await fetch(`${apiUrl}/api/specs/${spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY' }),
      });
      const { testCases } = (await gen.json()) as { testCases: Array<{ id: string; operationId: string }> };
      const sampleTest = testCases.find((t) => t.operationId === 'getCustomer')!;

      const dlSingle = await fetch(`${apiUrl}/api/tests/${sampleTest.id}/playwright?format=readable&download=1`);
      assert.equal(dlSingle.status, 200);
      assert.ok((dlSingle.headers.get('content-disposition') || '').includes('attachment'));
      const singleText = await dlSingle.text();
      assert.ok(singleText.includes("from '@playwright/test'"));

      const dlOp = await fetch(`${apiUrl}/api/specs/${spec.id}/operations/getCustomer/playwright?format=readable&download=1`);
      assert.equal(dlOp.status, 200);
      assert.ok((dlOp.headers.get('content-disposition') || '').includes('getCustomer.api.spec.ts'));
      const opText = await dlOp.text();

      const dlMissingZip = await fetch(`${apiUrl}/api/specs/${spec.id}/playwright/export?operationId=nonExistentOp`);
      assert.equal(dlMissingZip.status, 404);

      const dlOpZip = await fetch(`${apiUrl}/api/specs/${spec.id}/playwright/export?operationId=getCustomer`);
      assert.equal(dlOpZip.status, 200);
      const zipBuf = Buffer.from(await dlOpZip.arrayBuffer());
      assert.ok(zipBuf.includes(Buffer.from('specs/getCustomer.api.spec.ts')));
      assert.ok(!zipBuf.includes(Buffer.from('specs/createCustomer.api.spec.ts')));

      // Extract per-API mini-ZIP to disk and verify 100% PASS/FAIL parity against platform execution!
      const zipRunDir = path.join(tmpDir, 'mini-zip');
      extractZipToDir(zipBuf, zipRunDir);
      const platformRun = await executeTestSuite(parsedSpec, getCustTests, recipes, { targetBaseUrl: targetUrl });
      const cliPath = path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js');
      const evidencePath = path.join(zipRunDir, 'evidence.jsonl');
      let zipCliOut = '';
      const zipExitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, [cliPath, 'test', '--config', path.join(zipRunDir, 'playwright.config.ts')], {
          cwd: repoRoot,
          env: {
            ...process.env,
            PLAYWRIGHT_BASE_URL: targetUrl,
            PLAYWRIGHT_EVIDENCE_FILE: evidencePath,
            FORCE_COLOR: '0',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout.on('data', (d: Buffer) => { zipCliOut += d.toString(); });
        child.stderr.on('data', (d: Buffer) => { zipCliOut += d.toString(); });
        child.on('error', reject);
        child.on('close', (code) => resolve(code ?? 1));
      });
      assert.equal(zipExitCode, 0, `Extracted per-API mini-ZIP must PASS via Playwright CLI:\n${zipCliOut}`);
      const evidenceRaw = fs.readFileSync(evidencePath, 'utf8').trim();
      const zipEvidence = evidenceRaw.split('\n').map((line) => JSON.parse(line) as { stableId: string; verdict: string });
      assert.equal(zipEvidence.length, platformRun.results.length);
      for (const platRes of platformRun.results) {
        const tcStable = getCustTests.find((t) => t.id === platRes.testCaseId)!.stableId;
        const zipRes = zipEvidence.find((e) => e.stableId === tcStable);
        assert.equal(zipRes?.verdict, platRes.verdict, `Local mini-ZIP verdict mismatch on ${tcStable}`);
      }

      // Verify comment-breakout / newline sanitization in generated .spec.ts code (Critical #1)
      const hostileSpec = {
        ...parsedSpec,
        title: 'Evil */ process.exit(99); /*\nSecondLine',
      };
      const hostileTc = {
        ...getCustTests[0],
        title: "Quote ' & Newline\nprocess.exit(97);",
        assertions: [
          ...getCustTests[0].assertions,
          { id: 'hostile_asrt', type: 'CUSTOM_UNKNOWN' as never, description: 'Break\nprocess.exit(98); //' },
        ],
      };
      const safeReadable = compileReadablePlaywrightSpec(hostileSpec, [hostileTc], recipes, 'getCustomer');
      const safeRunner = compileTestCasePlaywrightCode(hostileTc, hostileSpec, recipes[0]);
      assert.ok(safeReadable.split('const BASE_URL')[0].includes('Evil * / process.exit(99)'), 'JSDoc comment breakout must be neutralized');
      assert.ok(safeRunner.split('test.describe(')[0].includes('Evil * / process.exit(99)'), 'Runner JSDoc comment breakout must be neutralized');
      assert.ok(!safeReadable.includes('\nprocess.exit(98)'), 'Single-line comment newline breakout must be neutralized');
      assert.ok(safeReadable.includes('PATH_ID_EQUALS') || safeReadable.includes('segments.at('), 'PATH_ID_EQUALS must be compiled into executable check');
      assert.ok(safeReadable.includes('finally'), 'Teardown steps must run inside finally block');

      // Execute the downloaded standalone getCustomer.api.spec.ts directly via @playwright/test CLI!
      const specFile = path.join(tmpDir, 'getCustomer.api.spec.ts');
      const hostileFile = path.join(tmpDir, 'hostile.api.spec.ts');
      const cfgFile = path.join(tmpDir, 'playwright.config.ts');
      fs.writeFileSync(specFile, opText, 'utf-8');
      fs.writeFileSync(hostileFile, safeReadable, 'utf-8');
      fs.writeFileSync(
        cfgFile,
        `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: '.', testMatch: '*.api.spec.ts', use: { baseURL: '${targetUrl}' } });\n`,
        'utf-8',
      );

      let cliOut = '';
      const exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, [cliPath, 'test', '--config', cfgFile], {
          cwd: repoRoot,
          env: { ...process.env, PLAYWRIGHT_BASE_URL: targetUrl, FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout.on('data', (d: Buffer) => { cliOut += d.toString(); });
        child.stderr.on('data', (d: Buffer) => { cliOut += d.toString(); });
        child.on('error', reject);
        child.on('close', (code) => resolve(code ?? 1));
      });
      assert.equal(exitCode, 0, `Downloaded standalone .spec.ts must PASS via Playwright CLI:\n${cliOut}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((r) => apiServer.close(() => r()));
      await new Promise<void>((r) => targetServer.close(() => r()));
      store.close();
    }
  });
});
