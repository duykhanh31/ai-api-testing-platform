import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.ts';
import { PlatformStore } from '../src/db/sqlite.ts';
import { scanSrsToOpenApiSpec } from '../src/services/srsApiScanner.ts';
import type { SpecRecord, TestCase } from '../../shared/types.ts';

const REAL_ECOMMERCE_QA_SRS_VI = `# ĐẶC TẢ YÊU CẦU PHẦN MỀM (SRS) DÀNH CHO TESTER / QA
**Dự án:** Hệ thống Đặt hàng & Thanh toán Trực tuyến (E-Commerce Web App)
**Phiên bản:** v1.0
**Trạng thái:** Ready for QA

---

## 1. Mục tiêu & Phạm vi

### 1.4 Ngoài phạm vi (Out-of-scope / Non-goals)
* Hoàn tiền tự động qua cổng thanh toán.
* Tích hợp đơn vị vận chuyển thứ 3 (GHN, GHTK) theo thời gian thực.

---

## 2. Yêu cầu chức năng (Functional Requirements)

### FR-01: Quản lý Giỏ hàng (Cart Management)
* **User Story:** Là một Customer, tôi muốn thêm/sửa/xóa sản phẩm trong giỏ hàng và xem trang \`/cart\` để chuẩn bị trước khi thanh toán.
* **Luồng ngoại lệ:** Nếu sản phẩm hết hàng trả lỗi \`409 Conflict\`.

### FR-02: Áp dụng Mã giảm giá (Voucher/Coupon)
* **User Story:** Là một Customer, tôi muốn nhập mã giảm giá tại giỏ hàng để được giảm chi phí đơn hàng.
* **Luồng ngoại lệ:** Mã sai hoặc hết hạn trả lỗi không hợp lệ.

### FR-03: Đặt hàng & Thanh toán (Checkout & Payment)
* **User Story:** Là một Customer, tôi muốn điền thông tin giao hàng và gọi API \`POST /orders\` để hoàn tất đơn hàng (COD hoặc VNPay callback).
* **Luồng ngoại lệ:** 2 user cùng mua sản phẩm cuối cùng nhận lỗi \`409 Conflict\`.

### FR-04: Quản lý & Hủy đơn hàng (Order Lifecycle)
* **Sơ đồ trạng thái:** \`PENDING\` -> \`CONFIRMED\` -> \`SHIPPING\` -> \`COMPLETED\`, hoặc hủy đơn sang \`CANCELLED\`.
* Xem chi tiết đơn hàng tại \`/orders/{id}\`, hủy đơn hàng ở trạng thái \`PENDING\`, và Admin cập nhật trạng thái đơn hàng.

---

## 3. Ma trận kiểm tra dữ liệu (Field Validation Matrix)

| Trường (Field) | Kiểu dữ liệu | Bắt buộc | Độ dài / Giới hạn | Quy tắc & Edge Cases cần test | Thông báo lỗi |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **Số lượng sp** | Integer | Có | \`1\` – \`99\` | Không cho nhập số 0, số âm. | Số lượng không hợp lệ. |
| **Mã giảm giá** | String | Không | 4 – 20 ký tự | Tự động trim khoảng trắng. | Mã giảm giá không hợp lệ. |
| **Họ tên nhận hàng** | String | Có | 2 – 100 ký tự | Chống XSS. | Vui lòng nhập họ tên. |
| **Số điện thoại** | String (Numeric) | Có | 10 ký tự | Bắt đầu bằng \`0\`. Chỉ chứa chữ số \`0-9\`. | SĐT không hợp lệ. |
| **Địa chỉ chi tiết** | String | Có | 10 – 255 ký tự | Cho phép chữ, số. | Địa chỉ tối thiểu 10 ký tự. |
| **Ghi chú đơn hàng** | String | Không | 0 – 500 ký tự | Cho phép emoji. | Ghi chú tối đa 500 ký tự. |

---

## 4. Ma trận phân quyền (Role & Permission Matrix)

| Hành động / Endpoint | Guest | Customer | Admin |
| :--- | :---: | :---: | :---: |
| Xem chi tiết đơn hàng của người khác | 401 Unauthorized | **403 Forbidden** | Cho phép |
| Hủy đơn hàng ở trạng thái PENDING | 401 | Cho phép | Cho phép |
| Cập nhật trạng thái sang SHIPPING / COMPLETED | 401 | **403 Forbidden** | Cho phép |
`;

describe('SRS-to-API Scanner: Standalone SRS Project Import & Per-API Test Generation', () => {
  it('scans a realistic Vietnamese QA SRS (FRs + Field Validation Matrix + Role Matrix) into a standalone SpecRecord while skipping Out-of-scope', async () => {
    const scanned = await scanSrsToOpenApiSpec({
      rawContent: REAL_ECOMMERCE_QA_SRS_VI,
      baseUrlOverride: 'http://localhost:4000',
    });

    assert.equal(scanned.spec.title, 'Hệ thống Đặt hàng & Thanh toán Trực tuyến (E-Commerce Web App)');
    assert.equal(scanned.spec.versionLabel, 'v1.0');
    assert.equal(scanned.spec.baseUrl, 'http://localhost:4000');
    assert.ok(scanned.spec.operations.length >= 6, `Expected >= 6 scanned APIs, got ${scanned.spec.operations.length}`);

    // Out-of-scope items (GHN, GHTK, auto-refund) MUST NOT be turned into API operations
    const allPathsAndIds = scanned.spec.operations.map((o) => `${o.operationId} ${o.path} ${o.summary}`).join(' ').toLowerCase();
    assert.ok(!allPathsAndIds.includes('ghn') && !allPathsAndIds.includes('ghtk'), 'Out-of-scope shipping integrations must be skipped');

    // Must scan Cart, Coupon, Place Order (POST /orders), and Order Cancel/Detail/Status endpoints
    const placeOrderOp = scanned.spec.operations.find(
      (o) => o.method === 'POST' && /\/orders$/i.test(o.path),
    );
    assert.ok(placeOrderOp, `Expected POST /orders operation, got: ${scanned.spec.operations.map((o) => `${o.method} ${o.path}`).join(', ')}`);
    assert.ok(placeOrderOp.hasConflict409, 'POST /orders must carry 409 Conflict from exception flow');
    assert.ok(placeOrderOp.responseStatuses.includes('401'), 'Protected endpoints must carry 401 from Role Matrix');

    // Field Validation Matrix constraints must be attached to POST /orders (recipientName 2..100, phone 10 chars, address 10..255, note max 500)
    const nameField = placeOrderOp.bodyFields.find((f) => /name|recipient/i.test(f.name));
    const phoneField = placeOrderOp.bodyFields.find((f) => /phone/i.test(f.name));
    const addressField = placeOrderOp.bodyFields.find((f) => /address/i.test(f.name));
    assert.ok(nameField && nameField.required && nameField.minLength === 2 && nameField.maxLength === 100);
    assert.ok(phoneField && phoneField.required && phoneField.minLength === 10 && phoneField.maxLength === 10);
    assert.ok(addressField && addressField.required && addressField.minLength === 10 && addressField.maxLength === 255);

    const couponOp = scanned.spec.operations.find((o) => /coupon|voucher/i.test(`${o.operationId} ${o.path}`));
    assert.ok(couponOp, 'Expected Coupon/Voucher API from FR-02');
    const couponField = couponOp.bodyFields.find((f) => /coupon|code|voucher/i.test(f.name));
    assert.ok(couponField && couponField.minLength === 4 && couponField.maxLength === 20);
  });

  it('creates an independent Spec via POST /api/specs/import-srs (leaving existing Petstore untouched), generates grouped ISTQB tests, and supports editing scanned paths', async () => {
    const store = new PlatformStore(':memory:');
    const server = http.createServer(createApp(store));
    let apiUrl = '';
    await new Promise<void>((r) =>
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') apiUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    try {
      // 1. Pre-existing Petstore spec is open in workspace
      const petImp = await fetch(`${apiUrl}/api/specs/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawContent: JSON.stringify({
            openapi: '3.0.3',
            info: { title: 'Swagger Petstore', version: '1.0.0' },
            paths: { '/pet': { get: { operationId: 'listPets', responses: { '200': { description: 'OK' } } } } },
          }),
        }),
      });
      const { spec: petSpec } = (await petImp.json()) as { spec: SpecRecord };

      // 2. Import SRS as a standalone new project -> creates a brand-new specId, leaving Petstore untouched!
      const srsImp = await fetch(`${apiUrl}/api/specs/import-srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawContent: REAL_ECOMMERCE_QA_SRS_VI,
          baseUrlOverride: 'http://localhost:4000',
        }),
      });
      assert.equal(srsImp.status, 200);
      const srsData = (await srsImp.json()) as { spec: SpecRecord; scannedCount: number };
      assert.notEqual(srsData.spec.id, petSpec.id, 'SRS import must create its own standalone spec!');
      assert.ok(srsData.scannedCount >= 6);

      // 3. Edit a scanned operation path in Tab 1 (e.g., coupon endpoint -> POST /api/v1/coupons/apply)
      const couponOp = srsData.spec.operations.find((o) => /coupon|voucher/i.test(`${o.operationId} ${o.path}`))!;
      const patchOp = await fetch(
        `${apiUrl}/api/specs/${srsData.spec.id}/operations/${encodeURIComponent(couponOp.operationId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'POST', path: '/api/v1/coupons/apply' }),
        },
      );
      assert.equal(patchOp.status, 200);
      const patchedSpec = ((await patchOp.json()) as { spec: SpecRecord }).spec;
      assert.ok(patchedSpec.operations.some((o) => o.path === '/api/v1/coupons/apply'));

      // 4. Generate ISTQB test suite directly from the SRS-scanned spec -> generates BVA/EP/Auth/409 tests per API!
      const genRes = await fetch(`${apiUrl}/api/specs/${srsData.spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });
      assert.equal(genRes.status, 200);
      const { testCases } = (await genRes.json()) as { testCases: TestCase[] };
      assert.ok(testCases.length >= 25, `Expected rich ISTQB suite (>=25 cases) from scanned SRS, got ${testCases.length}`);
      assert.ok(testCases.some((t) => t.category === 'BOUNDARY'), 'Must include BVA boundary tests from Field Validation Matrix');
      assert.ok(testCases.some((t) => t.category === 'SECURITY'), 'Must include 401/Security tests from Role Matrix');

      // 5. Importing SRS WITHOUT baseUrlOverride must bind to live built-in Contract Sandbox (/api/sandbox/:specId)
      //    and execute 100% PASS (0 SETUP_ERROR, 0 FAIL) via real @playwright/test!
      const autoSrsImp = await fetch(`${apiUrl}/api/specs/import-srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: REAL_ECOMMERCE_QA_SRS_VI }),
      });
      assert.equal(autoSrsImp.status, 200);
      const autoSrsData = (await autoSrsImp.json()) as { spec: SpecRecord };
      assert.ok(
        autoSrsData.spec.baseUrl.includes(`/api/sandbox/${autoSrsData.spec.id}`),
        `Expected built-in Contract Sandbox baseUrl instead of dead localhost:3000, got ${autoSrsData.spec.baseUrl}`,
      );

      // Verify single-API generation + single-API QA Senior Review in Vietnamese
      const singleOpGen = await fetch(`${apiUrl}/api/specs/${autoSrsData.spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'SCHEMA_ONLY',
          operationIds: ['createOrder'],
          includeExtendedIstqb: true,
        }),
      });
      assert.equal(singleOpGen.status, 200);

      const singleCovRes = await fetch(
        `${apiUrl}/api/specs/${autoSrsData.spec.id}/istqb-coverage?extended=true&operationId=createOrder`,
      );
      const singleCov = (await singleCovRes.json()) as { report: { overallCoveragePct: number } };
      assert.equal(singleCov.report.overallCoveragePct, 100);

      const singleRevRes = await fetch(`${apiUrl}/api/specs/${autoSrsData.spec.id}/tests/senior-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: 'createOrder', lang: 'vi' }),
      });
      const singleRev = (await singleRevRes.json()) as { review: { scorePct: number; summary: string } };
      assert.equal(singleRev.review.scorePct, 100);
      assert.match(singleRev.review.summary, /QA Senior/);

      // Generate full suite for all scanned SRS APIs and run live via @playwright/test against built-in Contract Sandbox!
      await fetch(`${apiUrl}/api/specs/${autoSrsData.spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });
      const runRes = await fetch(`${apiUrl}/api/specs/${autoSrsData.spec.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'PLAYWRIGHT' }),
      });
      assert.equal(runRes.status, 200);
      const runBody = (await runRes.json()) as {
        run: { total: number; passed: number; failed: number; setupErrors: number };
        results: Array<{ stableId: string; verdict: string; failureReason?: string }>;
      };
      const nonPass = runBody.results.filter((r) => r.verdict !== 'PASS');
      assert.equal(
        runBody.run.setupErrors,
        0,
        `Expected 0 SETUP_ERROR on SRS Contract Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`,
      );
      assert.equal(
        runBody.run.failed,
        0,
        `Expected 0 FAIL on SRS Contract Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`,
      );
      assert.equal(runBody.run.passed, runBody.run.total);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    }
  });

  it('scans the IEEE 830 Hotel Booking System API SRS into exact 7 APIs with inline body/query constraints and runs 100% PASS on Sandbox via Playwright', async () => {
    const HOTEL_BOOKING_SRS = `# Software Requirements Specification (SRS)
## Hotel Booking System API
**Standard:** IEEE Std 830-1998 | **Version:** 1.0

## 1. Scope
- **In Scope:** User authentication, hotel & room search, booking reservation lifecycle, payment processing.
- **Out of Scope (Excluded Features):** Physical key-card hardware integration and third-party accounting software.

## 2. User Roles & Permissions
| Role | Permissions |
| :--- | :--- |
| Guest | Register, Login, Search hotels, Create booking, View own bookings, Process payment |
| Admin | All Guest permissions + Manage hotel inventory (\`/api/v1/admin/*\`) |

## 3. Functional Requirements (REST API)

### 3.1 Authentication API
- **REQ-AUTH-01:** \`POST /api/v1/auth/register\` — Register a new user account with \`email\` (valid email format, required), \`password\` (string, min 8 chars, max 64 chars, required), and \`fullName\` (string, 2..100 chars, required). Return \`201 Created\`, \`409 Conflict\` if email already exists, \`422\` if validation fails.
- **REQ-AUTH-02:** \`POST /api/v1/auth/login\` — Authenticate credentials (\`email\`, \`password\`) and return \`200 OK\` with JWT Bearer \`token\`, or \`401 Unauthorized\` if invalid.

### 3.2 Hotel & Room Search API
- **REQ-SRCH-01:** \`GET /api/v1/hotels/search\` — Public endpoint accepting query params: \`city\` (string, max 80 chars), \`check_in_date\` (date string), \`check_out_date\` (date string), and \`capacity\` (integer, min 1, max 10). Return \`200 OK\` with list of available rooms.

### 3.3 Booking & Reservation API
- **REQ-BOOK-01:** \`POST /api/v1/bookings\` — Requires Bearer JWT (\`Guest\`). Create a tentative booking with \`roomId\` (string, required), \`guests\` (integer, min 1, max 10, required), \`nights\` (integer, min 1, max 30, required). Return \`201 Created\` (\`status: Pending_Payment\`), \`401\` if unauthenticated, \`422\` if out of bounds.
- **REQ-BOOK-02:** \`GET /api/v1/bookings/me\` — Requires Bearer JWT (\`Guest\`). Return \`200 OK\` with the current user's booking history, or \`401\` if unauthenticated.
- **REQ-BOOK-03:** \`POST /api/v1/bookings/{bookingId}/cancel\` — Requires Bearer JWT (\`Guest\`). Cancel an existing booking. Return \`200 OK\`, \`404 Not Found\` if booking does not exist, or \`409 Conflict\` if the booking is already cancelled.

### 3.4 Payment Processing API
- **REQ-PAY-01:** \`POST /api/v1/payments/process\` — Requires Bearer JWT (\`Guest\`). Process payment with \`bookingId\` (string, required), \`amount\` (integer, min 10000, max 500000000, required), \`method\` (enum: \`CARD\`, \`BANK_TRANSFER\`, \`EWALLET\`). Return \`200 OK\`, \`401\` if unauthenticated, \`422\` if invalid.
`;

    const store = new PlatformStore(':memory:');
    const server = http.createServer(createApp(store));
    let apiUrl = '';
    await new Promise<void>((r) =>
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') apiUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    try {
      const impRes = await fetch(`${apiUrl}/api/specs/import-srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: HOTEL_BOOKING_SRS }),
      });
      assert.equal(impRes.status, 200);
      const { spec, scannedCount } = (await impRes.json()) as { spec: SpecRecord; scannedCount: number };

      assert.equal(spec.title, 'Hotel Booking System API');
      assert.equal(spec.versionLabel, '1.0');
      assert.equal(
        scannedCount,
        7,
        `Expected exact 7 scanned APIs, got ${scannedCount}: ${spec.operations.map((o) => `${o.method} ${o.path}`).join(', ')}`,
      );

      const sigs = spec.operations.map((o) => `${o.method} ${o.path}`);
      for (const expectedSig of [
        'POST /api/v1/auth/register',
        'POST /api/v1/auth/login',
        'GET /api/v1/hotels/search',
        'POST /api/v1/bookings',
        'GET /api/v1/bookings/me',
        'POST /api/v1/bookings/{bookingId}/cancel',
        'POST /api/v1/payments/process',
      ]) {
        assert.ok(sigs.includes(expectedSig), `Missing scanned API ${expectedSig}; got: ${sigs.join(', ')}`);
      }
      assert.ok(!sigs.some((s) => /authentications|admin|key-card|accounting/i.test(s)));

      // Check inline body & query constraints + auth flags
      const regOp = spec.operations.find((o) => o.path === '/api/v1/auth/register')!;
      assert.equal(regOp.authHeader, undefined, 'Register must be public');
      assert.ok(!regOp.summary.includes('`'), `Expected clean summary without raw backticks, got: ${regOp.summary}`);
      assert.ok(regOp.responseStatuses.includes('201') && regOp.responseStatuses.includes('409'));
      const pwField = regOp.bodyFields.find((f) => f.name === 'password');
      const fullNameField = regOp.bodyFields.find((f) => f.name === 'fullName');
      assert.ok(pwField && pwField.required && pwField.minLength === 8 && pwField.maxLength === 64);
      assert.ok(fullNameField && fullNameField.required && fullNameField.minLength === 2 && fullNameField.maxLength === 100);

      const loginOp = spec.operations.find((o) => o.path === '/api/v1/auth/login')!;
      assert.equal(loginOp.authHeader, undefined, 'Login must be public');
      assert.ok(loginOp.bodyFields.some((f) => f.name === 'email') && loginOp.bodyFields.some((f) => f.name === 'password'));

      const searchOp = spec.operations.find((o) => o.path === '/api/v1/hotels/search')!;
      assert.equal(searchOp.authHeader, undefined, 'Hotel search must be public');
      const cityQ = searchOp.queryParams.find((q) => q.name === 'city');
      const capQ = searchOp.queryParams.find((q) => q.name === 'capacity');
      assert.ok(cityQ && cityQ.maxLength === 80);
      assert.ok(capQ && capQ.type === 'integer' && capQ.minimum === 1 && capQ.maximum === 10);

      const bookingOp = spec.operations.find((o) => o.method === 'POST' && o.path === '/api/v1/bookings')!;
      assert.ok(bookingOp.authHeader, 'POST /api/v1/bookings must require Bearer auth');
      const guestsF = bookingOp.bodyFields.find((f) => f.name === 'guests');
      const nightsF = bookingOp.bodyFields.find((f) => f.name === 'nights');
      assert.ok(guestsF && guestsF.minimum === 1 && guestsF.maximum === 10);
      assert.ok(nightsF && nightsF.minimum === 1 && nightsF.maximum === 30);

      const payOp = spec.operations.find((o) => o.path === '/api/v1/payments/process')!;
      assert.ok(payOp.authHeader, 'POST /api/v1/payments/process must require Bearer auth');
      const amountF = payOp.bodyFields.find((f) => f.name === 'amount');
      const methodF = payOp.bodyFields.find((f) => f.name === 'method');
      assert.ok(amountF && amountF.minimum === 10000 && amountF.maximum === 500000000);
      assert.deepEqual(methodF?.enum, ['CARD', 'BANK_TRANSFER', 'EWALLET']);

      // Generate Extended ISTQB suite, verify 100% ISTQB coverage, and run live via @playwright/test on Contract Sandbox
      const genRes = await fetch(`${apiUrl}/api/specs/${spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });
      assert.equal(genRes.status, 200);
      const { testCases } = (await genRes.json()) as { testCases: TestCase[] };
      assert.ok(testCases.length >= 30, `Expected rich ISTQB suite (>=30 cases) across 7 APIs, got ${testCases.length}`);

      const covRes = await fetch(`${apiUrl}/api/specs/${spec.id}/istqb-coverage?extended=true`);
      const covBody = (await covRes.json()) as { report: { overallCoveragePct: number } };
      assert.equal(covBody.report.overallCoveragePct, 100);

      const runRes = await fetch(`${apiUrl}/api/specs/${spec.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'PLAYWRIGHT' }),
      });
      assert.equal(runRes.status, 200);
      const runBody = (await runRes.json()) as {
        run: { total: number; passed: number; failed: number; setupErrors: number };
        results: Array<{ stableId: string; verdict: string; failureReason?: string }>;
      };
      const nonPass = runBody.results.filter((r) => r.verdict !== 'PASS');
      assert.equal(
        runBody.run.setupErrors,
        0,
        `Expected 0 SETUP_ERROR on Hotel Booking Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`,
      );
      assert.equal(
        runBody.run.failed,
        0,
        `Expected 0 FAIL on Hotel Booking Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`,
      );
      assert.equal(runBody.run.passed, runBody.run.total);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    }
  });

  it('scans GitHub H4 REST API Markdown SRS (TaskFlow style) into exact endpoints without bogus cross-cutting APIs', async () => {
    const TASKFLOW_H4_SRS = `# Software Requirements Specification (SRS)
## TaskFlow REST API Service
**Version:** 1.0.0

## 3. Specific Requirements: REST API Functional Requirements

### 3.1 Authentication & Security Endpoints

#### \`POST /api/v1/auth/login\`
* **ID:** \`FR-API-001\`
* **Description:** Authenticate user credentials and return JWT.
* **Request Body (JSON):**
  \`\`\`json
  { "email": "user@example.com", "password": "SecurePassword123!" }
  \`\`\`
* **Response Requirements:** Success (200 OK), Failure (401 Unauthorized).

### 3.2 Task Management Endpoints

#### \`GET /api/v1/tasks\`
* **ID:** \`FR-API-002\`
* **Description:** Allow authenticated users to retrieve paginated tasks.
* **Query Parameters:**
  * \`page\` (integer, optional): Page number.
  * \`limit\` (integer, optional): Items per page (min 1, max 100).
* **Response Requirements:** Success (200 OK), Failure (401 Unauthorized).

#### \`POST /api/v1/tasks\`
* **ID:** \`FR-API-003\`
* **Description:** Create a new task for the authenticated user.
* **Request Body (JSON):**
  \`\`\`json
  { "title": "Deploy microservice", "description": "Push container image" }
  \`\`\`
* **Response Requirements:** Success (201 Created), Failure (400 Bad Request).

#### \`DELETE /api/v1/tasks/{id}\`
* **ID:** \`FR-API-004\`
* **Description:** Delete an existing task owned by the authenticated user.
* **Response Requirements:** Success (204 No Content), Failure (403 Forbidden), Failure (404 Not Found).

### 3.3 Standardized Error Handling Requirements
* **ID:** \`FR-API-005\`
* **Description:** All API error responses must follow RFC 7807.
`;

    const scanned = await scanSrsToOpenApiSpec({ rawContent: TASKFLOW_H4_SRS });
    assert.equal(scanned.spec.title, 'TaskFlow REST API Service');
    assert.equal(scanned.spec.versionLabel, '1.0.0');
    const sigs = scanned.spec.operations.map((o) => `${o.method} ${o.path}`);
    assert.deepEqual(sigs, [
      'POST /api/v1/auth/login',
      'GET /api/v1/tasks',
      'POST /api/v1/tasks',
      'DELETE /api/v1/tasks/{id}',
    ]);
  });

  it('scans pure prose Vietnamese SRS without explicit paths into clean /books & /loans APIs, runs 100% PASS on Sandbox, and returns 404 JSON for unknown /api routes', async () => {
    const PROSE_LIBRARY_VI_SRS = `# Hệ thống Quản lý Thư viện Trực tuyến
## Yêu cầu chức năng
- Cho phép bạn đọc tìm kiếm danh sách sách theo từ khóa.
- Cho phép thủ thư thêm sách mới vào kho thư viện.
- Cho phép bạn đọc mượn sách và hủy phiếu mượn sách.
- Bắt buộc đăng nhập (401 Unauthorized) cho các thao tác thêm và mượn sách.
`;

    const store = new PlatformStore(':memory:');
    const server = http.createServer(createApp(store));
    let apiUrl = '';
    await new Promise<void>((r) =>
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') apiUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    try {
      // Unknown /api/* routes must return JSON 404, never SPA 200 HTML
      const notFoundRes = await fetch(`${apiUrl}/api/nonexistent-endpoint-check`);
      assert.equal(notFoundRes.status, 404);
      assert.match(notFoundRes.headers.get('content-type') || '', /application\/json/i);

      const impRes = await fetch(`${apiUrl}/api/specs/import-srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: PROSE_LIBRARY_VI_SRS }),
      });
      assert.equal(impRes.status, 200);
      const { spec } = (await impRes.json()) as { spec: SpecRecord };

      const paths = spec.operations.map((o) => `${o.method} ${o.path}`);
      assert.ok(!paths.some((p) => /phep/i.test(p)), `Must not use Vietnamese stopword "phep" as path: ${paths.join(', ')}`);
      assert.ok(paths.includes('GET /books'), `Expected GET /books in ${paths.join(', ')}`);
      assert.ok(paths.includes('POST /books'), `Expected POST /books in ${paths.join(', ')}`);
      assert.ok(paths.includes('POST /loans'), `Expected POST /loans in ${paths.join(', ')}`);
      assert.ok(paths.includes('POST /loans/{loanId}/cancel'), `Expected POST /loans/{loanId}/cancel in ${paths.join(', ')}`);
      assert.ok(paths.includes('POST /auth/login'), `Expected auto-synthesized POST /auth/login in ${paths.join(', ')}`);

      await fetch(`${apiUrl}/api/specs/${spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });

      const runRes = await fetch(`${apiUrl}/api/specs/${spec.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'PLAYWRIGHT' }),
      });
      assert.equal(runRes.status, 200);
      const runBody = (await runRes.json()) as {
        run: { total: number; passed: number; failed: number; setupErrors: number };
        results: Array<{ stableId: string; verdict: string; failureReason?: string }>;
      };
      const nonPass = runBody.results.filter((r) => r.verdict !== 'PASS');
      assert.equal(runBody.run.setupErrors, 0, `Expected 0 SETUP_ERROR on prose VI Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`);
      assert.equal(runBody.run.failed, 0, `Expected 0 FAIL on prose VI Sandbox, got: ${JSON.stringify(nonPass.slice(0, 5))}`);
      assert.equal(runBody.run.passed, runBody.run.total);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    }
  });

  it('clones any V1 SRS spec into a live V2 Sandbox with breaking/bound/new-endpoint changes and completes the full 4-step Playwright V1->V2 regression workflow', async () => {
    const V1_SRS = `# Software Requirements Specification (SRS)
## Parcel Delivery API
**Version:** 1.0

## 3. Functional Requirements (REST API)
### 3.1 Parcels
- **REQ-PRC-01:** \`POST /api/v1/parcels\` — Public endpoint. Create a parcel with \`recipient\` (string, 2..60 chars, required) and \`weightKg\` (integer, min 1, max 30, required). Return \`201 Created\`, \`422\` if invalid.
- **REQ-PRC-02:** \`GET /api/v1/parcels\` — Public endpoint accepting query param \`limit\` (integer, min 1, max 50). Return \`200 OK\`.
`;

    const store = new PlatformStore(':memory:');
    const server = http.createServer(createApp(store));
    let apiUrl = '';
    await new Promise<void>((r) =>
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') apiUrl = `http://127.0.0.1:${addr.port}`;
        r();
      }),
    );

    try {
      // 1. Import V1 SRS on Sandbox, generate tests, run V1 100% PASS, and lock V1 Baseline
      const impV1 = await fetch(`${apiUrl}/api/specs/import-srs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawContent: V1_SRS }),
      });
      assert.equal(impV1.status, 200);
      const { spec: v1Spec } = (await impV1.json()) as { spec: SpecRecord };

      await fetch(`${apiUrl}/api/specs/${v1Spec.id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCHEMA_ONLY', includeExtendedIstqb: true }),
      });
      const v1RunRes = await fetch(`${apiUrl}/api/specs/${v1Spec.id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'PLAYWRIGHT' }),
      });
      const v1Run = (await v1RunRes.json()) as { run: { id: string; passed: number; total: number } };
      assert.equal(v1Run.run.passed, v1Run.run.total);

      const blRes = await fetch(`${apiUrl}/api/baselines`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ specId: v1Spec.id, runId: v1Run.run.id, name: 'V1 Parcel Baseline' }),
      });
      assert.equal(blRes.status, 200);
      const { baseline } = (await blRes.json()) as { baseline: { id: string } };

      // 2. 1-Click Clone V2 Sandbox Spec with realistic breaking/bound/added changes
      const cloneRes = await fetch(`${apiUrl}/api/specs/${v1Spec.id}/clone-v2-sandbox`, { method: 'POST' });
      assert.equal(cloneRes.status, 200);
      const { spec: v2Spec, changesSummary } = (await cloneRes.json()) as {
        spec: SpecRecord;
        changesSummary: string[];
      };
      assert.ok(v2Spec.baseUrl.includes(`/api/sandbox/${v2Spec.id}`));
      assert.ok(changesSummary.length >= 2, `Expected V2 contract changes, got: ${JSON.stringify(changesSummary)}`);

      // 3. Step 1 & 2: Analyze & Lock Forecast
      const analyzeRes = await fetch(`${apiUrl}/api/maintain/forecast-analysis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baselineId: baseline.id, targetSpecId: v2Spec.id }),
      });
      assert.equal(analyzeRes.status, 200);
      const analysis = (await analyzeRes.json()) as {
        impacts: Array<{ testCaseId: string; classification: string }>;
      };
      const affectedIds = analysis.impacts.filter((i) => i.classification !== 'UNAFFECTED').map((i) => i.testCaseId);
      assert.ok(affectedIds.length >= 1, 'Expected at least 1 impacted test from V2 clone');

      const lockRes = await fetch(`${apiUrl}/api/maintain/forecasts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baselineId: baseline.id, targetSpecId: v2Spec.id, selectedTestIds: affectedIds }),
      });
      assert.equal(lockRes.status, 201);
      const { forecast } = (await lockRes.json()) as { forecast: { id: string } };

      // 4. Step 3A (Probe V1 on V2 Sandbox) -> real runtime TP evidence!
      const probeRes = await fetch(`${apiUrl}/api/maintain/forecasts/${forecast.id}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetBaseUrl: v2Spec.baseUrl }),
      });
      assert.equal(probeRes.status, 200);
      const { comparison: probeComp } = (await probeRes.json()) as {
        comparison: {
          accuracy: { truePositives: number };
          changeMetrics?: { missedChanges: number };
        };
      };
      assert.ok(probeComp.accuracy.truePositives >= 1, `Expected real TP >= 1 on V2 Sandbox probe, got ${JSON.stringify(probeComp.accuracy)}`);
      assert.equal(probeComp.changeMetrics?.missedChanges, 0);

      // 5. Step 3B (Preview -> Apply -> Run Adapted V2 Suite) -> HEALED_PASS + NEW_ENDPOINT_PASS
      const prevRes = await fetch(`${apiUrl}/api/maintain/forecasts/${forecast.id}/preview`, { method: 'POST' });
      assert.equal(prevRes.status, 200);
      const { preview } = (await prevRes.json()) as { preview: { id: string } };

      const applyRes = await fetch(`${apiUrl}/api/maintain/forecasts/${forecast.id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId: preview.id }),
      });
      assert.equal(applyRes.status, 200);

      const runAdaptedRes = await fetch(`${apiUrl}/api/maintain/forecasts/${forecast.id}/run`, { method: 'POST' });
      assert.equal(runAdaptedRes.status, 200);
      const { comparison: finalComp } = (await runAdaptedRes.json()) as {
        comparison: { rows: Array<{ outcome: string }> };
      };
      assert.ok(finalComp.rows.some((r) => r.outcome === 'HEALED_PASS'), 'Expected HEALED_PASS after V2 self-heal');
      assert.ok(finalComp.rows.some((r) => r.outcome === 'NEW_ENDPOINT_PASS'), 'Expected NEW_ENDPOINT_PASS for /api/v2/system-status');

      // 6. Step 4 (QA Expert in Vietnamese with evolved V1->V2 SRS context)
      const advRes = await fetch(`${apiUrl}/api/maintain/forecasts/${forecast.id}/expert-advisory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: 'vi' }),
      });
      assert.equal(advRes.status, 200);
      const { advisory } = (await advRes.json()) as {
        advisory: { executiveSummary: string; adaptationTips: Array<{ operationId: string }> };
      };
      assert.match(advisory.executiveSummary, /Đánh giá Chuyên gia QA/);
      assert.ok(advisory.adaptationTips.some((t) => t.operationId === 'SRS:REQ-V2-STATUS'));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    }
  });
});
