import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { loadBundledSrsTemplate } from '../src/services/skillLoader.ts';
import { parseOpenApiSpec } from '../src/services/openapiParser.ts';
import {
  generateSchemaTestCases,
  synthesizePrerequisiteRecipes,
} from '../src/services/testGenerator.ts';
import { executeTestSuite } from '../src/services/testRunner.ts';
import {
  buildSrsToSwaggerRtm,
  parseSrsDocumentDeterministic,
  synthesizeGapTestsFromRtm,
} from '../src/services/srsMapper.ts';
import { createApp } from '../src/app.ts';
import { PlatformStore } from '../src/db/sqlite.ts';
import type { SrsCoverageReport, SrsDocumentRecord } from '../../shared/types.ts';

const MINISHOP_OPENAPI = {
  openapi: '3.1.0',
  info: { title: 'Mini Shop API Lab', version: '1.0.0' },
  paths: {
    '/api/v1/products': {
      get: {
        operationId: 'listProducts',
        summary: 'List Products',
        parameters: [{ name: 'sku', in: 'query', required: false, schema: { type: 'string', maxLength: 40 } }],
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['items', 'total'],
                  properties: {
                    items: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['productId', 'sku', 'unitPrice'],
                        properties: {
                          productId: { type: 'string', format: 'uuid' },
                          sku: { type: 'string' },
                          unitPrice: { type: 'integer' },
                        },
                      },
                    },
                    total: { type: 'integer' },
                  },
                },
              },
            },
          },
          '422': { description: 'Validation error' },
        },
      },
    },
    '/api/v1/products/{productId}': {
      get: {
        operationId: 'getProduct',
        summary: 'Get Product',
        parameters: [{ name: 'productId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['productId', 'sku', 'unitPrice'],
                  properties: {
                    productId: { type: 'string', format: 'uuid' },
                    sku: { type: 'string' },
                    unitPrice: { type: 'integer' },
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
    '/api/v1/customers': {
      post: {
        operationId: 'createCustomer',
        summary: 'Create Customer',
        description: 'Create a customer with a unique email.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'email'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 100 },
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
                  required: ['customerId', 'name', 'email'],
                  properties: {
                    customerId: { type: 'string', format: 'uuid' },
                    name: { type: 'string' },
                    email: { type: 'string', format: 'email' },
                  },
                },
              },
            },
          },
          '409': { description: 'Duplicate email' },
          '422': { description: 'Validation error' },
        },
      },
    },
    '/api/v1/customers/{customerId}': {
      get: {
        operationId: 'getCustomer',
        summary: 'Get Customer',
        parameters: [{ name: 'customerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'OK' }, '404': { description: 'Not found' }, '422': { description: 'Invalid' } },
      },
    },
    '/api/v1/carts': {
      post: {
        operationId: 'createCart',
        summary: 'Create Cart',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['customerId'],
                properties: { customerId: { type: 'string', format: 'uuid' } },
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
                  required: ['cartId', 'customerId', 'status'],
                  properties: {
                    cartId: { type: 'string', format: 'uuid' },
                    customerId: { type: 'string', format: 'uuid' },
                    status: { type: 'string' },
                  },
                },
              },
            },
          },
          '404': { description: 'Not found' },
          '422': { description: 'Invalid' },
        },
      },
    },
    '/api/v1/carts/{cartId}': {
      get: {
        operationId: 'getCart',
        summary: 'Get Cart',
        parameters: [{ name: 'cartId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'OK' }, '404': { description: 'Not found' }, '422': { description: 'Invalid' } },
      },
    },
    '/api/v1/carts/{cartId}/items/{productId}': {
      put: {
        operationId: 'setCartItem',
        summary: 'Set Cart Item',
        parameters: [
          { name: 'cartId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'productId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['quantity'],
                properties: { quantity: { type: 'integer', minimum: 1, maximum: 99 } },
              },
            },
          },
        },
        responses: {
          '200': { description: 'OK' },
          '404': { description: 'Not found' },
          '409': { description: 'Cart already checked out' },
          '422': { description: 'Invalid' },
        },
      },
    },
    '/api/v1/orders': {
      post: {
        operationId: 'createOrder',
        summary: 'Create Order',
        description: 'Check out a nonempty OPEN cart and place an order.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['cartId'],
                properties: { cartId: { type: 'string', format: 'uuid' } },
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
                  required: ['orderId', 'cartId', 'customerId', 'status', 'items', 'totalAmount'],
                  properties: {
                    orderId: { type: 'string', format: 'uuid' },
                    cartId: { type: 'string', format: 'uuid' },
                    customerId: { type: 'string', format: 'uuid' },
                    status: { type: 'string', enum: ['PLACED', 'CANCELLED'] },
                    items: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['productId', 'quantity', 'unitPrice', 'lineTotal'],
                        properties: {
                          productId: { type: 'string', format: 'uuid' },
                          quantity: { type: 'integer' },
                          unitPrice: { type: 'integer', exclusiveMinimum: 0 },
                          lineTotal: { type: 'integer', exclusiveMinimum: 0 },
                        },
                      },
                    },
                    totalAmount: { type: 'integer', exclusiveMinimum: 0 },
                  },
                },
              },
            },
          },
          '404': { description: 'Not found' },
          '409': { description: 'Empty cart' },
          '422': { description: 'Invalid' },
        },
      },
    },
    '/api/v1/orders/{orderId}': {
      get: {
        operationId: 'getOrder',
        summary: 'Get Order',
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'OK' }, '404': { description: 'Not found' }, '422': { description: 'Invalid' } },
      },
    },
    '/api/v1/orders/{orderId}/cancel': {
      post: {
        operationId: 'cancelOrder',
        summary: 'Cancel Order',
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'OK' }, '404': { description: 'Not found' }, '409': { description: 'Conflict' }, '422': { description: 'Invalid' } },
      },
    },
  },
};

describe('ST-01: SRS Authoring, Rule-Based RTM Mapping & Fault Catching (+1 VND)', () => {
  it('detects 10 COVERED, 2 real RULE_GAPs, and 1 MISSING_API on Mini Shop V1 and catches the +1 VND order bug', async () => {
    let injectPlusOneVndFault = true;
    const carts = new Map<string, { customerId: string; status: 'OPEN' | 'CHECKED_OUT'; qty: number; productId: string }>();
    const orders = new Map<string, { cartId: string; status: 'PLACED' | 'CANCELLED' }>();
    const PROD_ID = '11111111-1111-4111-8111-111111111111';

    const app = express();
    app.use(express.json());
    app.get('/api/v1/products', (_req, res) =>
      res.json({ items: [{ productId: PROD_ID, sku: 'MUG-01', unitPrice: 120000 }], total: 1 }),
    );
    app.get('/api/v1/products/:id', (_req, res) =>
      res.json({ productId: PROD_ID, sku: 'MUG-01', unitPrice: 120000 }),
    );
    app.post('/api/v1/customers', (req, res) =>
      res.status(201).json({
        customerId: '22222222-2222-4222-8222-222222222222',
        name: req.body.name,
        email: req.body.email,
      }),
    );
    app.post('/api/v1/carts', (req, res) => {
      const cartId = `33333333-3333-4333-8333-${String(carts.size + 100000000000).slice(-12)}`;
      carts.set(cartId, { customerId: req.body.customerId, status: 'OPEN', qty: 0, productId: PROD_ID });
      res.status(201).json({ cartId, customerId: req.body.customerId, status: 'OPEN' });
    });
    app.put('/api/v1/carts/:cartId/items/:productId', (req, res) => {
      const cart = carts.get(req.params.cartId);
      if (!cart) return res.status(404).json({ error: 'Cart not found' });
      if (cart.status === 'CHECKED_OUT') return res.status(409).json({ error: 'Cart already checked out' });
      cart.qty = req.body.quantity;
      cart.productId = req.params.productId;
      return res.json({ cartId: req.params.cartId, status: cart.status });
    });
    app.post('/api/v1/orders', (req, res) => {
      const cart = carts.get(req.body.cartId);
      if (!cart) return res.status(404).json({ error: 'Cart not found' });
      if (cart.status !== 'OPEN' || cart.qty <= 0) return res.status(409).json({ error: 'Empty or closed cart' });
      cart.status = 'CHECKED_OUT';
      const orderId = `44444444-4444-4444-8444-${String(orders.size + 100000000000).slice(-12)}`;
      orders.set(orderId, { cartId: req.body.cartId, status: 'PLACED' });
      const lineTotal = cart.qty * 120000;
      const totalAmount = injectPlusOneVndFault ? lineTotal + 1 : lineTotal;
      return res.status(201).json({
        orderId,
        cartId: req.body.cartId,
        customerId: cart.customerId,
        status: 'PLACED',
        items: [{ productId: cart.productId, quantity: cart.qty, unitPrice: 120000, lineTotal }],
        totalAmount,
      });
    });
    app.post('/api/v1/orders/:orderId/cancel', (req, res) => {
      const ord = orders.get(req.params.orderId);
      if (!ord) return res.status(404).json({ error: 'Not found' });
      if (ord.status === 'CANCELLED') return res.status(409).json({ error: 'Already cancelled' });
      ord.status = 'CANCELLED';
      return res.json({ orderId: req.params.orderId, status: 'CANCELLED' });
    });

    const server = http.createServer(app);
    let baseUrl = '';
    await new Promise<void>((r) =>
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    try {
      const spec = parseOpenApiSpec(JSON.stringify(MINISHOP_OPENAPI), { baseUrlOverride: baseUrl });
      const recipes = synthesizePrerequisiteRecipes(spec);
      const baseTests = generateSchemaTestCases(spec, recipes);

      const tpl = loadBundledSrsTemplate('minishop');
      const reqs = parseSrsDocumentDeterministic(tpl.content);
      assert.equal(reqs.length, 13);

      const srsDoc: SrsDocumentRecord = {
        id: 'srs_minishop_v1',
        specId: spec.id,
        title: tpl.title,
        rawContent: tpl.content,
        mappingStatus: 'DRAFT',
        requirements: reqs,
        importedAt: new Date().toISOString(),
      };

      const initialRtm = buildSrsToSwaggerRtm(srsDoc, spec, baseTests);
      assert.equal(initialRtm.totalRequirements, 13);
      assert.equal(initialRtm.coveredCount, 10);
      assert.equal(initialRtm.ruleGapCount, 2);
      assert.equal(initialRtm.missingApiCount, 1);

      // 1. Baseline Swagger-only positive createOrder test MISSES the +1 VND fault!
      const swaggerOrderPos = baseTests.filter(
        (t) => t.operationId === 'createOrder' && t.category === 'POSITIVE',
      );
      const faultyRunBeforeSrs = await executeTestSuite(spec, swaggerOrderPos, recipes, { targetBaseUrl: baseUrl });
      assert.equal(faultyRunBeforeSrs.run.failed, 0, 'Swagger-only test misses the +1 VND arithmetic fault');

      // 2. Synthesize tests from SRS RULE_GAPs (REQ-MS-007B & REQ-MS-008B)
      const { addedTests, updatedExisting } = synthesizeGapTestsFromRtm(spec, recipes, srsDoc, baseTests);
      assert.equal(addedTests.length, 2);
      const allTests = [...updatedExisting, ...addedTests];

      // Updated RTM now marks both RULE_GAPs as COVERED (12/13 covered, only 1 MISSING_API left)
      const afterRtm = buildSrsToSwaggerRtm(srsDoc, spec, allTests);
      assert.equal(afterRtm.coveredCount, 12);
      assert.equal(afterRtm.ruleGapCount, 0);
      assert.equal(afterRtm.missingApiCount, 1);

      // 3. Execute the newly synthesized SRS gap tests against the faulty (+1 VND) server -> CATCHES IT!
      const gapRunOnFaulty = await executeTestSuite(spec, addedTests, recipes, { targetBaseUrl: baseUrl });
      const orderGapResult = gapRunOnFaulty.results.find((r) => r.operationId === 'createOrder');
      const cartLockResult = gapRunOnFaulty.results.find((r) => r.operationId === 'setCartItem');
      assert.equal(orderGapResult?.verdict, 'FAIL', 'SRS financial invariant test must catch +1 VND fault!');
      assert.equal(cartLockResult?.verdict, 'PASS', 'SRS checked-out cart lock test passes with HTTP 409');

      // 4. Fix the +1 VND fault -> both SRS gap tests PASS!
      injectPlusOneVndFault = false;
      const gapRunOnClean = await executeTestSuite(spec, addedTests, recipes, { targetBaseUrl: baseUrl });
      assert.equal(gapRunOnClean.run.passed, 2);
      assert.equal(gapRunOnClean.run.failed, 0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('serves SRS import, RTM human approval (DRAFT -> APPROVED), gap test generation, and ISTQB coverage over Express API', async () => {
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

    try {
      const imp = await fetch(`${apiUrl}/api/specs/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: JSON.stringify(MINISHOP_OPENAPI) }),
      });
      const { spec } = (await imp.json()) as { spec: { id: string } };

      await fetch(`${apiUrl}/api/specs/${spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });

      const srsRes = await fetch(`${apiUrl}/api/specs/${spec.id}/srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template: 'minishop' }),
      });
      assert.equal(srsRes.status, 200);
      const srsBody = (await srsRes.json()) as { coverageReport: SrsCoverageReport };
      assert.equal(srsBody.coverageReport.mappingStatus, 'DRAFT');
      assert.equal(srsBody.coverageReport.ruleGapCount, 2);

      const appRes = await fetch(`${apiUrl}/api/specs/${spec.id}/srs/approve`, { method: 'POST' });
      assert.equal(appRes.status, 200);
      const appBody = (await appRes.json()) as { coverageReport: SrsCoverageReport };
      assert.equal(appBody.coverageReport.mappingStatus, 'APPROVED');

      const gapRes = await fetch(`${apiUrl}/api/specs/${spec.id}/srs/generate-gap-tests`, { method: 'POST' });
      assert.equal(gapRes.status, 200);
      const gapBody = (await gapRes.json()) as { addedCount: number; coverageReport: SrsCoverageReport };
      assert.equal(gapBody.addedCount, 2);
      assert.equal(gapBody.coverageReport.ruleGapCount, 0);
      assert.equal(gapBody.coverageReport.coveredCount, 12);

      // Regenerating schema tests in Tab 2 must preserve synthesized SRS gap tests & requirementIds
      const regenRes = await fetch(`${apiUrl}/api/specs/${spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });
      assert.equal(regenRes.status, 200);
      const afterRegenSrs = await fetch(`${apiUrl}/api/specs/${spec.id}/srs`);
      const afterRegenBody = (await afterRegenSrs.json()) as { coverageReport: SrsCoverageReport };
      assert.equal(afterRegenBody.coverageReport.ruleGapCount, 0, 'SRS gap tests must survive Studio test regeneration');
      assert.equal(afterRegenBody.coverageReport.coveredCount, 12);

      // Deleting an earlier POS test and re-synthesizing gap tests must never produce duplicate stableIds
      const allBeforeDel = store.listTestCases(spec.id);
      const firstCreateOrderPos = allBeforeDel.find((t) => t.stableId === 'TC-createOrder-POS-001');
      const srsCreateOrderGap = allBeforeDel.find((t) => t.istqbRuleId?.startsWith('ISTQB-SRS:REQ-MS-008B'));
      assert.ok(firstCreateOrderPos && srsCreateOrderGap);
      // Create a second POS test first, then delete POS-001 and the SRS gap test so existingInCat===1 while POS-002 exists
      store.upsertTestCase({
        ...firstCreateOrderPos,
        id: 'tc_manual_pos2',
        stableId: 'TC-createOrder-POS-002',
        source: 'MANUAL',
      });
      store.deleteTestCase(firstCreateOrderPos.id);
      store.deleteTestCase(srsCreateOrderGap.id);
      const gapAgain = await fetch(`${apiUrl}/api/specs/${spec.id}/srs/generate-gap-tests`, { method: 'POST' });
      assert.equal(gapAgain.status, 200);
      const afterDelTests = store.listTestCases(spec.id);
      const stableSet = new Set(afterDelTests.map((t) => t.stableId));
      assert.equal(stableSet.size, afterDelTests.length, 'stableIds must remain 100% unique after deletions');

      // Empty testCaseIds subset on POST /runs must be rejected with HTTP 400 rather than running full suite
      const emptyRunRes = await fetch(`${apiUrl}/api/specs/${spec.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testCaseIds: [] }),
      });
      assert.equal(emptyRunRes.status, 400);
    } finally {
      await new Promise<void>((r) => apiServer.close(() => r()));
      store.close();
    }
  });

  it('parses freeform EN/VI requirements (user stories, shall, BA tables, CSV) without REQ codes and maps via Vietnamese/English AST scoring', () => {
    const spec = parseOpenApiSpec(JSON.stringify(MINISHOP_OPENAPI), { baseUrlOverride: 'http://localhost:3001' });
    const recipes = synthesizePrerequisiteRecipes(spec);
    const baseTests = generateSchemaTestCases(spec, recipes);

    // 1. Freeform Vietnamese User Stories & Gherkin (no REQ- codes, no explicit HTTP paths!)
    const viUserStories = `
# Tài liệu Yêu cầu Nghiệp vụ Mua Sắm (BA User Stories)

1. Là khách hàng, tôi muốn xem danh sách sản phẩm và tìm theo mã SKU để chọn mặt hàng cần mua.
2. Là khách hàng, tôi muốn đăng ký tài khoản khách hàng mới bằng tên và email; nếu trùng email phải trả lỗi 409.
3. Là khách hàng, tôi muốn khởi tạo giỏ hàng mới để bắt đầu mua sắm.
4. Khi đơn hàng đang ở trạng thái đã đặt, khách hàng phải được phép hủy đơn hàng; nếu hủy lần hai phải báo lỗi 409.
5. Hệ thống phải xuất báo cáo thuế GTGT hàng quý ra định dạng PDF gửi Cục Thuế.
6. Mật khẩu quản trị nội bộ phải mã hóa chuẩn AES-256 ở tầng lưu trữ đĩa cứng.
`;
    const parsedVi = parseSrsDocumentDeterministic(viUserStories);
    assert.equal(parsedVi.length, 6, `Expected 6 freeform VI requirements, got ${parsedVi.length}`);
    assert.equal(parsedVi[0].code, 'REQ-001');

    const viDoc: SrsDocumentRecord = {
      id: 'srs_vi_freeform',
      specId: spec.id,
      title: 'VI User Stories',
      rawContent: viUserStories,
      mappingStatus: 'DRAFT',
      requirements: parsedVi,
      importedAt: new Date().toISOString(),
    };
    const viRtm = buildSrsToSwaggerRtm(viDoc, spec, baseTests);
    const row1 = viRtm.rows.find((r) => r.requirementCode === 'REQ-001');
    const row2 = viRtm.rows.find((r) => r.requirementCode === 'REQ-002');
    const row3 = viRtm.rows.find((r) => r.requirementCode === 'REQ-003');
    const row4 = viRtm.rows.find((r) => r.requirementCode === 'REQ-004');
    const row5 = viRtm.rows.find((r) => r.requirementCode === 'REQ-005');
    assert.deepEqual(row1?.operationIds, ['listProducts']);
    assert.deepEqual(row2?.operationIds, ['createCustomer']);
    assert.deepEqual(row3?.operationIds, ['createCart']);
    assert.deepEqual(row4?.operationIds, ['cancelOrder']);
    assert.equal(row5?.status, 'MISSING_API');

    // 2. Header-aware Vietnamese BA Markdown Table (must NOT use Module column as Title!)
    const baTable = `
| Mã REQ | Phân hệ | Endpoint | Quy tắc nghiệp vụ bắt buộc |
| :--- | :--- | :--- | :--- |
| REQ-BA-01 | Danh mục sản phẩm | GET /api/v1/products | Trả về danh sách sản phẩm mở bán theo SKU. |
| REQ-BA-02 | Thanh toán | POST /api/v1/orders/{orderId}/pay | Thanh toán trực tuyến qua cổng VNPay. |
`;
    const parsedTable = parseSrsDocumentDeterministic(baTable);
    assert.equal(parsedTable.length, 2);
    assert.equal(parsedTable[0].module, 'Danh mục sản phẩm');
    assert.ok(
      parsedTable[0].title.includes('danh sách sản phẩm'),
      `Expected title from rule column rather than module column, got "${parsedTable[0].title}"`,
    );

    // 3. CSV Requirement Sheet
    const csvSrs = `Code,Module,Endpoint,Requirement\nREQ-CSV-01,Catalog,GET /api/v1/products,"System shall return available products"`;
    const parsedCsv = parseSrsDocumentDeterministic(csvSrs);
    assert.equal(parsedCsv.length, 1);
    assert.equal(parsedCsv[0].code, 'REQ-CSV-01');
    assert.equal(parsedCsv[0].expectedMethod, 'GET');
    assert.equal(parsedCsv[0].expectedPathPattern, '/api/v1/products');
  });

  it('enforces RTM Approval Gate (blocks 0% Petstore mismatch & NEEDS_REVIEW), supports per-row human override, N/A denominator exclusion, Quick Rule Builder, and V1->V2 SRS inheritance', async () => {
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

    const PETSTORE_MINI = {
      openapi: '3.0.3',
      info: { title: 'Swagger Petstore - OpenAPI 3.0', version: '1.0.27' },
      paths: {
        '/pet': {
          post: {
            operationId: 'addPet',
            summary: 'Add a new pet to the store',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: { name: { type: 'string' }, status: { type: 'string' } },
                  },
                },
              },
            },
            responses: { '200': { description: 'OK' } },
          },
          put: {
            operationId: 'updatePet',
            summary: 'Update an existing pet',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: { id: { type: 'integer' }, name: { type: 'string' } },
                  },
                },
              },
            },
            responses: { '200': { description: 'OK' } },
          },
        },
        '/store/order': {
          post: {
            operationId: 'placeOrder',
            summary: 'Place an order for a pet',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['petId', 'quantity'],
                    properties: {
                      petId: { type: 'integer' },
                      quantity: { type: 'integer', minimum: 1 },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['id', 'quantity'],
                      properties: { id: { type: 'integer' }, quantity: { type: 'integer' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    try {
      const petImp = await fetch(`${apiUrl}/api/specs/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: JSON.stringify(PETSTORE_MINI), versionLabel: 'V1' }),
      });
      const { spec: petSpec } = (await petImp.json()) as { spec: { id: string } };
      await fetch(`${apiUrl}/api/specs/${petSpec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY' }),
      });

      // 1. Reproduce user screenshot bug: importing MiniShop SRS onto Petstore -> 0% presence -> Approve MUST BE BLOCKED (400)!
      const wrongSrs = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template: 'minishop' }),
      });
      const wrongBody = (await wrongSrs.json()) as { coverageReport: SrsCoverageReport };
      assert.equal(wrongBody.coverageReport.endpointPresencePct, 0);

      const blockedZeroApprove = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(blockedZeroApprove.status, 400, 'Approve RTM must reject 0% mismatched SRS!');

      // 2. Import freeform English requirements onto Petstore (including 1 ambiguous requirement -> NEEDS_REVIEW & 1 NFR)
      const freeformPetSrs = `
1. The system shall allow staff to add a new pet to the store catalog.
2. The system shall manage pet records in the store catalog.
3. The system must allow customers to place an order for a pet.
4. All database backups must be encrypted at rest using KMS keys.
`;
      const petSrsRes = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Petstore Freeform SRS', rawContent: freeformPetSrs }),
      });
      assert.equal(petSrsRes.status, 200);
      const petSrsData = (await petSrsRes.json()) as { srs: SrsDocumentRecord; coverageReport: SrsCoverageReport };
      assert.equal(petSrsData.srs.requirements.length, 4);
      // Row 2 ("manage pet records") touches both POST /pet and PUT /pet ambiguously -> NEEDS_REVIEW!
      assert.ok(
        (petSrsData.coverageReport.needsReviewCount ?? 0) >= 1,
        `Expected ambiguous requirement to trigger NEEDS_REVIEW, got rows: ${JSON.stringify(petSrsData.coverageReport.rows.map((r) => ({ code: r.requirementCode, status: r.status, ops: r.operationIds })))}`,
      );

      // Approve must be blocked while NEEDS_REVIEW > 0
      const blockedReviewApprove = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmLowPresence: true }),
      });
      assert.equal(blockedReviewApprove.status, 400, 'Approve RTM must block while NEEDS_REVIEW rows remain');

      // 3. Human resolves NEEDS_REVIEW row -> updatePet, marks NFR row 4 -> NOT_APPLICABLE, and adds Quick Rule on row 3 (placeOrder)
      const req2 = petSrsData.srs.requirements[1];
      const req3 = petSrsData.srs.requirements[2];
      const req4 = petSrsData.srs.requirements[3];
      const patchRes = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs/mappings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [
            { requirementId: req2.id, operationIds: ['updatePet'] },
            { requirementId: req4.id, manualStatus: 'NOT_APPLICABLE' },
            {
              requirementId: req3.id,
              operationIds: ['placeOrder'],
              quickRule: {
                kind: 'FIELD_GTE',
                targetPath: '$.quantity',
                expectedValue: 1,
                expectedStatus: 200,
                description: 'Echoed order quantity must be >= 1',
              },
            },
          ],
        }),
      });
      assert.equal(patchRes.status, 200);
      const patchedBody = (await patchRes.json()) as { coverageReport: SrsCoverageReport };
      assert.equal(patchedBody.coverageReport.needsReviewCount, 0);
      assert.equal(patchedBody.coverageReport.notApplicableCount, 1);
      assert.equal(patchedBody.coverageReport.applicableRequirements, 3, 'N/A NFR row must be excluded from denominator');
      assert.equal(patchedBody.coverageReport.endpointPresencePct, 100);
      assert.equal(patchedBody.coverageReport.ruleGapCount, 1, 'Quick Rule creates an actionable RULE_GAP until synthesized');

      // Now Approve succeeds!
      const okApprove = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(okApprove.status, 200);

      // Synthesize gap test for the Quick Rule -> 100% covered (3/3 applicable)!
      const synthQuick = await fetch(`${apiUrl}/api/specs/${petSpec.id}/srs/generate-gap-tests`, {
        method: 'POST',
      });
      assert.equal(synthQuick.status, 200);
      const synthBody = (await synthQuick.json()) as { addedCount: number; coverageReport: SrsCoverageReport };
      assert.equal(synthBody.addedCount, 1);
      assert.equal(synthBody.coverageReport.requirementCoveragePct, 100);

      // 4. Import Petstore V2 and test 1-click SRS Inheritance from V1
      const petV2Imp = await fetch(`${apiUrl}/api/specs/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: JSON.stringify(PETSTORE_MINI), versionLabel: 'V2' }),
      });
      const { spec: petV2 } = (await petV2Imp.json()) as { spec: { id: string } };
      const inheritRes = await fetch(`${apiUrl}/api/specs/${petV2.id}/srs/inherit`, { method: 'POST' });
      assert.equal(inheritRes.status, 200);
      const inheritBody = (await inheritRes.json()) as { srs: SrsDocumentRecord };
      assert.equal(inheritBody.srs.requirements.length, 4);
      assert.equal(inheritBody.srs.mappingStatus, 'DRAFT');

      // 5. Verify downloadable SRS example endpoint works
      const exDl = await fetch(`${apiUrl}/api/srs-examples/petstore-ieee830`);
      assert.equal(exDl.status, 200);
      assert.ok((exDl.headers.get('content-disposition') || '').includes('attachment'));
    } finally {
      await new Promise<void>((r) => apiServer.close(() => r()));
      store.close();
    }
  });
});
