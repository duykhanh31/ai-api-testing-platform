import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import express from 'express';
import { createApp } from '../src/app.ts';
import { PlatformStore } from '../src/db/sqlite.ts';
import { compileReadablePlaywrightSpec } from '../src/services/playwrightCompiler.ts';
import { parseOpenApiSpec } from '../src/services/openapiParser.ts';
import { generateSchemaTestCases, synthesizePrerequisiteRecipes } from '../src/services/testGenerator.ts';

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

      const dlOpZip = await fetch(`${apiUrl}/api/specs/${spec.id}/playwright/export?operationId=getCustomer`);
      assert.equal(dlOpZip.status, 200);
      const zipBuf = Buffer.from(await dlOpZip.arrayBuffer());
      assert.ok(zipBuf.includes(Buffer.from('specs/getCustomer.api.spec.ts')));
      assert.ok(!zipBuf.includes(Buffer.from('specs/createCustomer.api.spec.ts')));

      // Execute the downloaded standalone getCustomer.api.spec.ts directly via @playwright/test CLI!
      const specFile = path.join(tmpDir, 'getCustomer.api.spec.ts');
      const cfgFile = path.join(tmpDir, 'playwright.config.ts');
      fs.writeFileSync(specFile, opText, 'utf-8');
      fs.writeFileSync(
        cfgFile,
        `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: '.', use: { baseURL: '${targetUrl}' } });\n`,
        'utf-8',
      );

      const cliPath = path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js');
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
