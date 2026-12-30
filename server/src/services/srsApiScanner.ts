import crypto from 'node:crypto';
import { parseOpenApiSpec } from './openapiParser.ts';
import {
  buildSrsToSwaggerRtm,
  parseSrsDocumentDeterministic,
  stripVietnameseDiacritics,
} from './srsMapper.ts';
import {
  synthesizePrerequisiteRecipes,
  type ZeroCostAiCallOptions,
} from './testGenerator.ts';
import type {
  HttpMethod,
  PrerequisiteRecipe,
  SpecRecord,
  SrsCoverageReport,
  SrsDocumentRecord,
  SrsRequirement,
} from '../../../shared/types.ts';

interface ScannedFieldSpec {
  name: string;
  label: string;
  type: 'string' | 'integer' | 'number' | 'boolean';
  format?: string;
  pattern?: string;
  required: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  enum?: string[];
  domains: string[];
}

interface ScannedEndpointDraft {
  operationId: string;
  method: HttpMethod;
  path: string;
  summary: string;
  description: string;
  tag: string;
  reqCode: string;
  domain: string;
  requiresAuth: boolean;
  has403: boolean;
  has404: boolean;
  has409: boolean;
  fields: ScannedFieldSpec[];
  responseIdField?: string;
}

function normAscii(input: string): string {
  return stripVietnameseDiacritics(input)
    .toLowerCase()
    .replace(/[^a-z0-9/_{}:.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toCamelIdentifier(raw: string): string {
  const clean = stripVietnameseDiacritics(raw)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[*_`]/g, ' ')
    .trim();
  const norm = clean.toLowerCase();
  if (/so luong|quantity|\bqty\b/.test(norm)) return 'quantity';
  if (/ma giam gia|voucher|coupon/.test(norm)) return 'couponCode';
  if (/ho ten|ten nguoi nhan|recipient/.test(norm)) return 'recipientName';
  if (/so dien thoai|\bsdt\b|phone/.test(norm)) return 'phone';
  if (/dia chi|address/.test(norm)) return 'address';
  if (/ghi chu|note|comment/.test(norm)) return 'note';
  if (/email/.test(norm)) return 'email';
  if (/mat khau|password/.test(norm)) return 'password';
  if (/don gia|unit price|\bprice\b|gia tien/.test(norm)) return 'unitPrice';
  if (/trang thai|status/.test(norm)) return 'status';
  if (/ten|name/.test(norm)) return 'name';

  const parts = norm.split(/[^a-z0-9]+/).filter(Boolean);
  if (parts.length === 0) return 'value';
  return parts
    .map((p, idx) => (idx === 0 ? p : p[0].toUpperCase() + p.slice(1)))
    .join('');
}

function inferFieldDomains(fieldName: string, rawRowText: string): string[] {
  const norm = normAscii(rawRowText);
  const domains = new Set<string>();
  if (fieldName === 'quantity' || /gio hang|cart|stock|san pham/.test(norm)) {
    domains.add('cart');
  }
  if (fieldName === 'couponCode' || /giam gia|coupon|voucher/.test(norm)) {
    domains.add('coupon');
  }
  if (
    ['recipientName', 'phone', 'address', 'note'].includes(fieldName) ||
    /nhan hang|giao hang|don hang|order|checkout/.test(norm)
  ) {
    domains.add('order');
  }
  if (fieldName === 'email' || fieldName === 'password' || /khach hang|user|customer|account/.test(norm)) {
    domains.add('user');
    domains.add('customer');
  }
  return Array.from(domains);
}

export function stripOutOfScopeSections(rawText: string): string {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  let skipUntilHeadingLevel: number | null = null;

  for (const line of lines) {
    const hMatch = line.trim().match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const hNorm = normAscii(hMatch[2]);
      if (skipUntilHeadingLevel !== null && level <= skipUntilHeadingLevel) {
        skipUntilHeadingLevel = null;
      }
      if (
        /\b(out of scope|out-of-scope|non-goals?|non goals?|ngoai pham vi|khong thuoc pham vi|checklist edge cases|tuong thich trinh duyet)\b/.test(
          hNorm,
        )
      ) {
        skipUntilHeadingLevel = level;
        continue;
      }
    }
    if (skipUntilHeadingLevel !== null) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

function extractProjectMetadata(rawText: string, fallbackTitle?: string, fallbackVersion?: string): {
  title: string;
  version: string;
} {
  if (fallbackTitle?.trim()) {
    return { title: fallbackTitle.trim(), version: fallbackVersion?.trim() || 'v1.0' };
  }
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  let version = fallbackVersion?.trim() || '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const projMatch = line.match(/^\*{0,2}(?:Dự án|Du an|Project|Hệ thống|System)\s*:\*{0,2}\s*(.+)$/i);
    if (projMatch && !title) {
      title = projMatch[1].replace(/\*+/g, '').trim();
    }
    const verMatch = line.match(/^\*{0,2}(?:Phiên bản|Phien ban|Version)\s*:\*{0,2}\s*(.+)$/i);
    if (verMatch && !version) {
      version = verMatch[1].replace(/\*+/g, '').trim();
    }
  }

  if (!title) {
    const firstH1 = lines.find((l) => /^#\s+/.test(l.trim()));
    if (firstH1) {
      title = firstH1.replace(/^#+\s+/, '').replace(/\s*[—–-]\s*Software Requirements.*$/i, '').trim();
    }
  }
  return {
    title: title || 'SRS Scanned API Project',
    version: version || 'v1.0',
  };
}

function parseFieldValidationMatrices(cleanText: string): ScannedFieldSpec[] {
  const lines = cleanText.split('\n');
  const fields: ScannedFieldSpec[] = [];
  let headers: string[] | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('|') || !line.endsWith('|')) {
      headers = null;
      continue;
    }
    const cells = line.slice(1, -1).split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;

    const nextLine = (lines[i + 1] || '').trim();
    const nextIsSep =
      nextLine.startsWith('|') &&
      nextLine.endsWith('|') &&
      nextLine.slice(1, -1).split('|').every((c) => /^:?-{2,}:?$/.test(c.trim()));

    if (!headers && nextIsSep) {
      const hNorm = cells.map(normAscii).join(' | ');
      if (/\b(truong|field|tham so|thuoc tinh)\b/.test(hNorm) && /\b(kieu|type|gioi han|do dai|bat buoc|required)\b/.test(hNorm)) {
        headers = cells.map(normAscii);
      }
      continue;
    }

    if (!headers) continue;
    const findIdx = (re: RegExp) => headers!.findIndex((h) => re.test(h));
    const fieldIdx = findIdx(/\b(truong|field|tham so|thuoc tinh)\b/);
    const typeIdx = findIdx(/\b(kieu|type)\b/);
    const reqIdx = findIdx(/\b(bat buoc|required)\b/);
    const boundIdx = findIdx(/\b(do dai|gioi han|limit|length|range)\b/);
    const ruleIdx = findIdx(/\b(quy tac|rule|edge|mo ta)\b/);

    const rawLabel = (cells[fieldIdx >= 0 ? fieldIdx : 0] || '').replace(/\*+/g, '').trim();
    if (!rawLabel) continue;
    const name = toCamelIdentifier(rawLabel);
    const rawType = normAscii(cells[typeIdx] || 'string');
    const type: ScannedFieldSpec['type'] = /integer|\bint\b|so nguyen/.test(rawType)
      ? 'integer'
      : /\bnumber\b|float|decimal|so thuc/.test(rawType)
        ? 'number'
        : /boolean|bool/.test(rawType)
          ? 'boolean'
          : 'string';
    const rawReq = normAscii(cells[reqIdx] || '');
    const required = /\b(co|yes|true|required|bat buoc|1)\b/.test(rawReq) && !/\bkhong\b/.test(rawReq);

    const rawBound = stripVietnameseDiacritics(cells[boundIdx] || '').replace(/`/g, '');
    const rangeMatch = rawBound.match(/(\d+)\s*(?:–|—|-|\.\.|to|den)\s*(\d+)/i);
    const exactLenMatch = !rangeMatch ? rawBound.match(/\b(\d+)\s*(?:ky tu|chars?|characters?|chu so|digits?)\b/i) : null;

    let minimum: number | undefined;
    let maximum: number | undefined;
    let minLength: number | undefined;
    let maxLength: number | undefined;

    if (type === 'integer' || type === 'number') {
      if (rangeMatch) {
        minimum = Number(rangeMatch[1]);
        maximum = Number(rangeMatch[2]);
      }
    } else if (type === 'string') {
      if (rangeMatch) {
        minLength = Number(rangeMatch[1]);
        maxLength = Number(rangeMatch[2]);
      } else if (exactLenMatch) {
        minLength = Number(exactLenMatch[1]);
        maxLength = Number(exactLenMatch[1]);
      }
    }

    const combinedRule = normAscii(`${rawType} ${rawBound} ${cells[ruleIdx] || ''}`);
    let pattern: string | undefined;
    if (name === 'phone' && minLength === 10 && maxLength === 10 && /bat dau bang 0|0-9/.test(combinedRule)) {
      pattern = '^0[0-9]{9}$';
    }

    fields.push({
      name,
      label: rawLabel,
      type,
      format: name === 'email' ? 'email' : undefined,
      pattern,
      required,
      minimum,
      maximum,
      minLength,
      maxLength,
      domains: inferFieldDomains(name, `${rawLabel} ${cells.join(' ')}`),
    });
  }

  return fields;
}

function parseRolePermissionHints(cleanText: string): { has401: boolean; has403: boolean } {
  const norm = normAscii(cleanText);
  return {
    has401: /\b401\b|\bunauthorized\b|\bbat buoc dang nhap\b/.test(norm),
    has403: /\b403\b|\bforbidden\b|\bidor\b/.test(norm),
  };
}

interface FunctionalSection {
  code: string;
  title: string;
  body: string;
}

function extractFunctionalSections(cleanText: string): FunctionalSection[] {
  const lines = cleanText.split('\n');
  const sections: FunctionalSection[] = [];
  let cur: FunctionalSection | null = null;
  let inMajorFunctionalChapter = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      if (cur) {
        sections.push(cur);
        cur = null;
      }
      const hNorm = normAscii(h2[1]);
      inMajorFunctionalChapter = /\b(yeu cau chuc nang|functional requirements|business requirements|api requirements)\b/.test(
        hNorm,
      );
      continue;
    }

    const frHeading = line.match(/^#{2,4}\s+((?:FR|REQ|UC|US)-[A-Z0-9_-]+)\s*[:\-–—]\s*(.+)$/i);
    if (frHeading) {
      // Skip bullet index lines (those start with * or -, whereas this starts with ###)
      if (cur) sections.push(cur);
      cur = {
        code: frHeading[1].toUpperCase(),
        title: frHeading[2].trim(),
        body: '',
      };
      continue;
    }

    if (cur) {
      cur.body += (cur.body ? '\n' : '') + line;
    } else if (inMajorFunctionalChapter && /^###\s+(.+)$/.test(line)) {
      const m = line.match(/^###\s+(.+)$/)!;
      cur = {
        code: `FR-${String(sections.length + 1).padStart(2, '0')}`,
        title: m[1].trim(),
        body: '',
      };
    }
  }
  if (cur) sections.push(cur);
  return sections;
}

function inferDomainSlug(titleAndBody: string): { domain: string; pluralPath: string; tag: string; idParam: string } {
  const norm = normAscii(titleAndBody);
  if (/\b(gio hang|cart|basket)\b/.test(norm)) {
    return { domain: 'cart', pluralPath: '/cart', tag: 'Cart Management', idParam: 'productId' };
  }
  if (/\b(ma giam gia|voucher|coupon|khuyen mai|discount)\b/.test(norm)) {
    return { domain: 'coupon', pluralPath: '/coupons', tag: 'Promotions & Coupons', idParam: 'couponCode' };
  }
  if (/\b(don hang|dat hang|order|checkout|thanh toan)\b/.test(norm)) {
    return { domain: 'order', pluralPath: '/orders', tag: 'Orders & Checkout', idParam: 'orderId' };
  }
  if (/\b(san pham|product|catalog|danh muc)\b/.test(norm)) {
    return { domain: 'product', pluralPath: '/products', tag: 'Products', idParam: 'productId' };
  }
  if (/\b(khach hang|customer)\b/.test(norm)) {
    return { domain: 'customer', pluralPath: '/customers', tag: 'Customers', idParam: 'customerId' };
  }
  if (/\b(thu cung|pet)\b/.test(norm)) {
    return { domain: 'pet', pluralPath: '/pets', tag: 'Pets', idParam: 'petId' };
  }
  if (/\b(tiem chung|vaccination|vaccine)\b/.test(norm)) {
    return { domain: 'vaccination', pluralPath: '/vaccinations', tag: 'Veterinary', idParam: 'vaccinationId' };
  }
  if (/\b(nguoi dung|tai khoan|user|account|dang nhap|login)\b/.test(norm)) {
    return { domain: 'user', pluralPath: '/users', tag: 'Users & Auth', idParam: 'userId' };
  }
  const words = norm.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^(quan|chuc|nang|system|shall|must)$/.test(w));
  const base = words[0] || 'items';
  const plural = base.endsWith('s') ? base : `${base}s`;
  return {
    domain: base,
    pluralPath: `/${plural}`,
    tag: base[0].toUpperCase() + base.slice(1),
    idParam: `${base}Id`,
  };
}

function buildScannedDrafts(
  cleanText: string,
  matrixFields: ScannedFieldSpec[],
  roleHints: { has401: boolean; has403: boolean },
): { drafts: ScannedEndpointDraft[]; srsRequirements: SrsRequirement[] } {
  const drafts: ScannedEndpointDraft[] = [];
  const seenKey = new Set<string>();

  const addDraft = (draft: ScannedEndpointDraft) => {
    const normKey = `${draft.method} ${draft.path.replace(/\{[^}]+\}/g, '{id}').toLowerCase()}`;
    if (seenKey.has(normKey)) return;
    seenKey.add(normKey);
    drafts.push(draft);
  };

  const fieldsForDomain = (domain: string): ScannedFieldSpec[] =>
    matrixFields.filter((f) => f.domains.includes(domain));

  const sections = extractFunctionalSections(cleanText);

  if (sections.length > 0) {
    const srsRequirements: SrsRequirement[] = [];

    for (const sec of sections) {
      const full = `${sec.title}\n${sec.body}`;
      const norm = normAscii(full);
      const has409 = /\b(409|conflict|het hang|trung|double|da huy|cannot|khong the chuyen nguoc)\b/.test(norm);
      const explicitLine = sec.body.match(/[-*]\s*\*\*Endpoint:\*\*\s*(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/i);
      const info = inferDomainSlug(sec.title || full);

      srsRequirements.push({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: sec.code,
        title: sec.title,
        module: info.tag,
        description: sec.body.slice(0, 260).replace(/\s+/g, ' ').trim() || sec.title,
        expectedMethod: explicitLine ? (explicitLine[1].toUpperCase() as HttpMethod) : undefined,
        expectedPathPattern: explicitLine ? explicitLine[2] : undefined,
        businessRules: [sec.title],
        priority: 'HIGH',
        extractionSource: 'STRUCTURED',
      });

      // 1. Explicit IEEE-830 Endpoint declaration
      if (explicitLine) {
        const method = explicitLine[1].toUpperCase() as HttpMethod;
        const rawPath = explicitLine[2].trim();
        const opSlug = rawPath
          .split('/')
          .filter((s) => s && !s.startsWith('{') && !/^api$|^v\d+$/i.test(s))
          .map((s, idx) => (idx === 0 ? s : s[0].toUpperCase() + s.slice(1)))
          .join('');
        addDraft({
          operationId: `${method.toLowerCase()}_${opSlug || sec.code.toLowerCase()}`.replace(/[^a-zA-Z0-9_]/g, '_'),
          method,
          path: rawPath,
          summary: `${sec.code}: ${sec.title}`,
          description: sec.body.slice(0, 300),
          tag: info.tag,
          reqCode: sec.code,
          domain: info.domain,
          requiresAuth: roleHints.has401 && !/products?$/i.test(rawPath),
          has403: roleHints.has403,
          has404: /\{[^}]+\}/.test(rawPath) || /\b404\b/.test(norm),
          has409,
          fields: method === 'GET' || method === 'DELETE' ? [] : fieldsForDomain(info.domain),
          responseIdField: info.idParam,
        });
        continue;
      }

      // 2. Multi-action Functional Requirement Blocks (e.g., FR-01 Cart, FR-02 Coupon, FR-03 Checkout, FR-04 Order Lifecycle)
      if (info.domain === 'cart') {
        const cartFields = fieldsForDomain('cart');
        const itemFields: ScannedFieldSpec[] = [
          {
            name: 'productId',
            label: 'Product ID',
            type: 'string',
            required: true,
            minLength: 1,
            maxLength: 64,
            domains: ['cart'],
          },
          ...(cartFields.length > 0
            ? cartFields
            : [{ name: 'quantity', label: 'Quantity', type: 'integer' as const, required: true, minimum: 1, maximum: 99, domains: ['cart'] }]),
        ];
        addDraft({
          operationId: 'getCart',
          method: 'GET',
          path: '/cart',
          summary: `${sec.code}: View shopping cart`,
          description: sec.title,
          tag: info.tag,
          reqCode: sec.code,
          domain: 'cart',
          requiresAuth: roleHints.has401,
          has403: false,
          has404: false,
          has409: false,
          fields: [],
          responseIdField: 'cartId',
        });
        if (/\b(them|add)\b/.test(norm)) {
          addDraft({
            operationId: 'addCartItem',
            method: 'POST',
            path: '/cart/items',
            summary: `${sec.code}: Add item to cart`,
            description: sec.title,
            tag: info.tag,
            reqCode: sec.code,
            domain: 'cart',
            requiresAuth: roleHints.has401,
            has403: false,
            has404: true,
            has409,
            fields: itemFields,
            responseIdField: 'productId',
          });
        }
        if (/\b(sua|tang|giam|cap nhat|update|set)\b/.test(norm)) {
          addDraft({
            operationId: 'updateCartItem',
            method: 'PUT',
            path: '/cart/items/{productId}',
            summary: `${sec.code}: Update cart item quantity`,
            description: sec.title,
            tag: info.tag,
            reqCode: sec.code,
            domain: 'cart',
            requiresAuth: roleHints.has401,
            has403: false,
            has404: true,
            has409,
            fields: itemFields.filter((f) => f.name !== 'productId'),
          });
        }
        if (/\b(xoa|delete|remove)\b/.test(norm)) {
          addDraft({
            operationId: 'removeCartItem',
            method: 'DELETE',
            path: '/cart/items/{productId}',
            summary: `${sec.code}: Remove item from cart`,
            description: sec.title,
            tag: info.tag,
            reqCode: sec.code,
            domain: 'cart',
            requiresAuth: roleHints.has401,
            has403: false,
            has404: true,
            has409: false,
            fields: [],
          });
        }
        continue;
      }

      if (info.domain === 'coupon') {
        const cFields = fieldsForDomain('coupon');
        addDraft({
          operationId: 'applyCoupon',
          method: 'POST',
          path: '/cart/coupons',
          summary: `${sec.code}: ${sec.title}`,
          description: sec.body.slice(0, 240),
          tag: info.tag,
          reqCode: sec.code,
          domain: 'coupon',
          requiresAuth: roleHints.has401,
          has403: false,
          has404: true,
          has409: true,
          fields:
            cFields.length > 0
              ? cFields
              : [{ name: 'couponCode', label: 'Coupon Code', type: 'string', required: true, minLength: 4, maxLength: 20, domains: ['coupon'] }],
        });
        continue;
      }

      if (info.domain === 'order') {
        const isLifecycleOrCancel = /\b(huy|cancel|trang thai|lifecycle|confirmed|shipping|completed)\b/.test(norm) && !/\bpost \/orders\b|\bcheckout\b/.test(norm);
        const orderFields = fieldsForDomain('order');
        if (!isLifecycleOrCancel || /\b(dat hang|checkout|post \/orders)\b/.test(norm)) {
          addDraft({
            operationId: 'createOrder',
            method: 'POST',
            path: '/orders',
            summary: `${sec.code}: ${sec.title}`,
            description: sec.body.slice(0, 260),
            tag: info.tag,
            reqCode: sec.code,
            domain: 'order',
            requiresAuth: roleHints.has401,
            has403: false,
            has404: false,
            has409,
            fields:
              orderFields.length > 0
                ? [
                    ...orderFields,
                    {
                      name: 'paymentMethod',
                      label: 'Payment Method',
                      type: 'string',
                      required: true,
                      enum: /\bvnpay\b/.test(norm) ? ['COD', 'VNPAY'] : ['COD'],
                      domains: ['order'],
                    },
                  ]
                : [
                    { name: 'recipientName', label: 'Recipient Name', type: 'string', required: true, minLength: 2, maxLength: 100, domains: ['order'] },
                    { name: 'address', label: 'Address', type: 'string', required: true, minLength: 10, maxLength: 255, domains: ['order'] },
                  ],
            responseIdField: 'orderId',
          });
          if (/\b(vnpay|ipn|callback)\b/.test(norm)) {
            addDraft({
              operationId: 'handlePaymentCallback',
              method: 'POST',
              path: '/payments/vnpay/callback',
              summary: `${sec.code}: Payment gateway IPN callback`,
              description: 'Verify payment gateway callback and transition order to PAID or PAYMENT_FAILED',
              tag: 'Payments',
              reqCode: sec.code,
              domain: 'payment',
              requiresAuth: false,
              has403: false,
              has404: true,
              has409: false,
              fields: [
                { name: 'orderId', label: 'Order ID', type: 'string', required: true, minLength: 1, maxLength: 64, domains: ['payment'] },
                { name: 'transactionStatus', label: 'Transaction Status', type: 'string', required: true, enum: ['SUCCESS', 'FAILED'], domains: ['payment'] },
              ],
            });
          }
        }

        if (isLifecycleOrCancel || /\b(chi tiet don|lich su don|\/orders\/\{id\})\b/.test(norm)) {
          addDraft({
            operationId: 'getOrderById',
            method: 'GET',
            path: '/orders/{orderId}',
            summary: `${sec.code}: Get order details`,
            description: sec.title,
            tag: info.tag,
            reqCode: sec.code,
            domain: 'order',
            requiresAuth: roleHints.has401,
            has403: roleHints.has403,
            has404: true,
            has409: false,
            fields: [],
            responseIdField: 'orderId',
          });
        }
        if (/\b(huy|cancel)\b/.test(norm)) {
          addDraft({
            operationId: 'cancelOrder',
            method: 'POST',
            path: '/orders/{orderId}/cancel',
            summary: `${sec.code}: Cancel order`,
            description: 'Cancel PENDING order and restore product stock & coupon quota',
            tag: info.tag,
            reqCode: sec.code,
            domain: 'order',
            requiresAuth: roleHints.has401,
            has403: roleHints.has403,
            has404: true,
            has409: true,
            fields: [
              { name: 'reason', label: 'Cancel Reason', type: 'string', required: false, minLength: 0, maxLength: 200, domains: ['order'] },
            ],
          });
        }
        if (/\b(confirmed|shipping|completed|cap nhat trang thai)\b/.test(norm)) {
          addDraft({
            operationId: 'updateOrderStatus',
            method: 'PATCH',
            path: '/orders/{orderId}/status',
            summary: `${sec.code}: Admin update order status`,
            description: 'Transition order state (PENDING -> CONFIRMED -> SHIPPING -> COMPLETED)',
            tag: info.tag,
            reqCode: sec.code,
            domain: 'order',
            requiresAuth: true,
            has403: true,
            has404: true,
            has409: true,
            fields: [
              {
                name: 'status',
                label: 'Order Status',
                type: 'string',
                required: true,
                enum: ['CONFIRMED', 'SHIPPING', 'COMPLETED', 'CANCELLED'],
                domains: ['order'],
              },
            ],
          });
        }
        continue;
      }

      // Generic functional block fallback for any domain (Books, Rooms, Pets, Employees, etc.)
      const method: HttpMethod = /\b(xoa|delete|remove)\b/.test(norm)
        ? 'DELETE'
        : /\b(cap nhat|sua|update|edit)\b/.test(norm)
          ? 'PUT'
          : /\b(xem|danh sach|tra cuu|tim|list|get|view|find)\b/.test(norm)
            ? 'GET'
            : 'POST';
      const needsId = method === 'PUT' || method === 'DELETE' || (method === 'GET' && /\b(chi tiet|by id|detail)\b/.test(norm));
      const path = needsId ? `${info.pluralPath}/{${info.idParam}}` : info.pluralPath;
      const dFields = fieldsForDomain(info.domain);
      addDraft({
        operationId: `${method.toLowerCase()}_${info.domain}_${sec.code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        method,
        path,
        summary: `${sec.code}: ${sec.title}`,
        description: sec.body.slice(0, 240) || sec.title,
        tag: info.tag,
        reqCode: sec.code,
        domain: info.domain,
        requiresAuth: roleHints.has401,
        has403: roleHints.has403,
        has404: needsId,
        has409,
        fields:
          method === 'GET' || method === 'DELETE'
            ? []
            : dFields.length > 0
              ? dFields
              : [{ name: 'name', label: 'Name', type: 'string', required: true, minLength: 1, maxLength: 120, domains: [info.domain] }],
        responseIdField: info.idParam,
      });
    }

    return { drafts, srsRequirements };
  }

  // Fallback for tables, CSVs, and bulleted/numbered freeform requirement lists without FR/REQ headings
  const reqs = parseSrsDocumentDeterministic(cleanText);
  for (const req of reqs) {
    const full = `${req.title} ${req.description}`;
    const norm = normAscii(full);
    // Skip pure non-functional archival/encryption sentences
    if (/\b(aes-256|tls 1\.3|cold archive|365 days|kms keys|do phan giai|1920x1080)\b/.test(norm) && !req.expectedPathPattern) {
      continue;
    }
    const info = inferDomainSlug(full);
    const has409 = /\b(409|conflict|trung|duplicate|het hang|lan thu hai|lan hai)\b/.test(norm);
    let method: HttpMethod = req.expectedMethod || 'GET';
    let path = req.expectedPathPattern || info.pluralPath;

    if (!req.expectedPathPattern) {
      if (/\b(dang nhap|login)\b/.test(norm)) {
        method = 'POST';
        path = '/auth/login';
      } else if (/\b(huy|cancel)\b/.test(norm)) {
        method = 'POST';
        path = `${info.pluralPath}/{${info.idParam}}/cancel`;
      } else if (/\b(xoa|delete|remove)\b/.test(norm)) {
        method = 'DELETE';
        path = `${info.pluralPath}/{${info.idParam}}`;
      } else if (/\b(cap nhat|sua|update|edit|set)\b/.test(norm)) {
        method = 'PUT';
        path = `${info.pluralPath}/{${info.idParam}}`;
      } else if (/\b(tao|them|dang ky|khoi tao|dat|ap ma|upload|record|add|create|register|place|apply)\b/.test(norm)) {
        method = 'POST';
        path = info.pluralPath;
      } else if (/\b(chi tiet|theo ma|theo id|by id|by numeric id|by uuid|detail|retrieve an existing)\b/.test(norm)) {
        method = 'GET';
        path = `${info.pluralPath}/{${info.idParam}}`;
      } else {
        method = 'GET';
        path = info.pluralPath;
      }
    }

    const dFields = fieldsForDomain(info.domain);
    const opBase = `${method.toLowerCase()}_${path
      .split('/')
      .filter((s) => s && !s.startsWith('{') && !/^api$|^v\d+$/i.test(s))
      .join('_')}`;

    addDraft({
      operationId: `${opBase}_${req.code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      method,
      path,
      summary: `${req.code}: ${req.title.slice(0, 90)}`,
      description: req.description,
      tag: req.module !== 'General' ? req.module : info.tag,
      reqCode: req.code,
      domain: info.domain,
      requiresAuth: roleHints.has401 && path !== '/auth/login',
      has403: roleHints.has403,
      has404: /\{[^}]+\}/.test(path) || (req.expectedStatuses ?? []).includes(404),
      has409: has409 || (req.expectedStatuses ?? []).includes(409),
      fields:
        method === 'GET' || method === 'DELETE'
          ? []
          : dFields.length > 0
            ? dFields
            : [{ name: 'name', label: 'Name', type: 'string', required: true, minLength: 1, maxLength: 100, domains: [info.domain] }],
      responseIdField: info.idParam,
    });
  }

  return { drafts, srsRequirements: reqs };
}

function ensureAuthLoginDraftIfProtected(drafts: ScannedEndpointDraft[]): ScannedEndpointDraft[] {
  const anyAuth = drafts.some((d) => d.requiresAuth);
  const hasLogin = drafts.some((d) => /\b(login|signin|token|authenticate)\b/i.test(`${d.operationId} ${d.path}`));
  if (!anyAuth || hasLogin) return drafts;

  const loginDraft: ScannedEndpointDraft = {
    operationId: 'loginUser',
    method: 'POST',
    path: '/auth/login',
    summary: 'AUTH: Authenticate user session & issue Bearer token',
    description: 'Authenticate user credentials and return JWT Bearer token for protected endpoints.',
    tag: 'Authentication',
    reqCode: 'AUTH-01',
    domain: 'auth',
    requiresAuth: false,
    has403: false,
    has404: false,
    has409: false,
    fields: [
      {
        name: 'email',
        label: 'Email',
        type: 'string',
        format: 'email',
        required: true,
        minLength: 5,
        maxLength: 120,
        domains: ['auth'],
      },
      {
        name: 'password',
        label: 'Password',
        type: 'string',
        required: true,
        minLength: 6,
        maxLength: 64,
        domains: ['auth'],
      },
    ],
    responseIdField: 'token',
  };
  return [loginDraft, ...drafts];
}

function compileDraftsToOpenApi31(
  meta: { title: string; version: string; baseUrl: string },
  drafts: ScannedEndpointDraft[],
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  const anyAuth = drafts.some((d) => d.requiresAuth);

  for (const d of drafts) {
    const pathKey = d.path.startsWith('/') ? d.path : `/${d.path}`;
    paths[pathKey] = paths[pathKey] || {};

    const pathParamNames = Array.from(pathKey.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
    const parameters: Array<Record<string, unknown>> = pathParamNames.map((pName) => ({
      name: pName,
      in: 'path',
      required: true,
      schema: { type: 'string', minLength: 1 },
    }));

    if (d.method === 'GET' && !pathParamNames.length && /product|catalog|pet/i.test(d.domain)) {
      parameters.push({
        name: d.domain === 'pet' ? 'status' : 'sku',
        in: 'query',
        required: false,
        schema:
          d.domain === 'pet'
            ? { type: 'string', enum: ['available', 'pending', 'sold'] }
            : { type: 'string', maxLength: 40 },
      });
    }

    const reqProps: Record<string, unknown> = {};
    const requiredList: string[] = [];
    for (const f of d.fields) {
      const propSchema: Record<string, unknown> = { type: f.type };
      if (f.format) propSchema.format = f.format;
      if (f.pattern) propSchema.pattern = f.pattern;
      if (f.minimum !== undefined) propSchema.minimum = f.minimum;
      if (f.maximum !== undefined) propSchema.maximum = f.maximum;
      if (f.minLength !== undefined) propSchema.minLength = f.minLength;
      if (f.maxLength !== undefined) propSchema.maxLength = f.maxLength;
      if (f.enum && f.enum.length > 0) propSchema.enum = f.enum;
      reqProps[f.name] = propSchema;
      if (f.required) requiredList.push(f.name);
    }

    const successCode = d.method === 'POST' && !/cancel|callback|login|coupons/i.test(pathKey) ? '201' : '200';
    const respProps: Record<string, unknown> = {
      ...(d.responseIdField ? { [d.responseIdField]: { type: 'string' } } : { ok: { type: 'boolean' } }),
      ...Object.fromEntries(
        Object.entries(reqProps).slice(0, 4).map(([k, v]) => [k, v]),
      ),
    };

    const responses: Record<string, unknown> = {
      [successCode]: {
        description: 'Success',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: Object.keys(respProps).slice(0, 1),
              properties: respProps,
            },
          },
        },
      },
    };
    if (d.fields.length > 0 || parameters.length > 0) {
      responses['422'] = { description: 'Validation Error' };
    }
    if (d.requiresAuth) {
      responses['401'] = { description: 'Unauthorized' };
    }
    if (d.has403) {
      responses['403'] = { description: 'Forbidden' };
    }
    if (d.has404) {
      responses['404'] = { description: 'Resource Not Found' };
    }
    if (d.has409) {
      responses['409'] = { description: 'Business State / Stock Conflict' };
    }

    const opObj: Record<string, unknown> = {
      operationId: d.operationId,
      summary: d.summary,
      description: d.description,
      tags: [d.tag],
      ...(d.requiresAuth ? { security: [{ bearerAuth: [] }] } : { security: [] }),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(d.fields.length > 0
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    ...(requiredList.length > 0 ? { required: requiredList } : {}),
                    properties: reqProps,
                  },
                },
              },
            },
          }
        : {}),
      responses,
    };

    paths[pathKey][d.method.toLowerCase()] = opObj;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: meta.title,
      version: meta.version,
      description: 'Synthesized directly from Software Requirements Specification (SRS) by API TestBench.',
    },
    servers: [{ url: meta.baseUrl }],
    ...(anyAuth
      ? {
          components: {
            securitySchemes: {
              bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
            },
          },
        }
      : {}),
    paths,
  };
}

export async function scanSrsToOpenApiSpec(params: {
  rawContent: string;
  title?: string;
  baseUrlOverride?: string;
  sandboxOrigin?: string;
  versionLabel?: string;
  aiOptions?: ZeroCostAiCallOptions;
}): Promise<{
  spec: SpecRecord;
  recipes: PrerequisiteRecipe[];
  srs: SrsDocumentRecord;
  coverageReport: SrsCoverageReport;
  scannedCount: number;
}> {
  const raw = params.rawContent.trim();
  if (!raw) {
    throw new Error('Provide non-empty SRS or requirement content to scan APIs.');
  }

  const meta = extractProjectMetadata(raw, params.title, params.versionLabel);
  const cleanText = stripOutOfScopeSections(raw);
  const matrixFields = parseFieldValidationMatrices(cleanText);
  const roleHints = parseRolePermissionHints(cleanText);
  const rawScanned = buildScannedDrafts(cleanText, matrixFields, roleHints);
  const drafts = ensureAuthLoginDraftIfProtected(rawScanned.drafts);
  const srsRequirements = rawScanned.srsRequirements;

  if (drafts.length === 0) {
    throw new Error(
      'Could not detect any functional API requirements in this document. Include functional requirements, user stories, or endpoint rules.',
    );
  }

  const preGeneratedSpecId = `spec_${crypto.randomUUID().slice(0, 8)}`;
  const defaultSandboxUrl = params.sandboxOrigin
    ? `${params.sandboxOrigin.replace(/\/+$/, '')}/api/sandbox/${preGeneratedSpecId}`
    : 'http://localhost:3000';
  const baseUrl = (params.baseUrlOverride?.trim() || defaultSandboxUrl).replace(/\/+$/, '');
  const openApiObj = compileDraftsToOpenApi31(
    { title: meta.title, version: meta.version, baseUrl },
    drafts,
  );

  const spec = parseOpenApiSpec(openApiObj, {
    id: preGeneratedSpecId,
    baseUrlOverride: baseUrl,
    versionLabel: params.versionLabel?.trim() || meta.version,
  });
  const recipes = synthesizePrerequisiteRecipes(spec);

  const mappedRequirements: SrsRequirement[] =
    srsRequirements.length > 0
      ? srsRequirements.map((r) => {
          const matchingDrafts = drafts.filter((d) => d.reqCode === r.code);
          return matchingDrafts.length > 0
            ? {
                ...r,
                manualOperationIds: matchingDrafts.map((d) => d.operationId),
              }
            : r;
        })
      : drafts.map((d, idx) => ({
          id: `req_${crypto.randomUUID().slice(0, 8)}`,
          code: d.reqCode || `REQ-${String(idx + 1).padStart(3, '0')}`,
          title: d.summary,
          module: d.tag,
          description: d.description,
          expectedMethod: d.method,
          expectedPathPattern: d.path,
          businessRules: [d.summary],
          priority: 'HIGH',
          manualOperationIds: [d.operationId],
        }));

  const srs: SrsDocumentRecord = {
    id: `srs_${crypto.randomUUID().slice(0, 10)}`,
    specId: spec.id,
    title: `${meta.title} (SRS)`,
    rawContent: raw,
    mappingStatus: 'APPROVED',
    requirements: mappedRequirements,
    importedAt: new Date().toISOString(),
  };
  const coverageReport = buildSrsToSwaggerRtm(srs, spec, []);

  return {
    spec,
    recipes,
    srs,
    coverageReport,
    scannedCount: spec.operations.length,
  };
}

export function updateOperationEndpointInSpec(
  spec: SpecRecord,
  operationId: string,
  patch: { method?: string; path?: string },
): SpecRecord {
  const existingOp = spec.operations.find((o) => o.operationId === operationId);
  if (!existingOp) {
    throw new Error(`Operation "${operationId}" not found.`);
  }
  const nextMethod = (patch.method?.trim().toUpperCase() || existingOp.method) as HttpMethod;
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(nextMethod)) {
    throw new Error(`Unsupported HTTP method "${nextMethod}".`);
  }
  const rawNextPath = (patch.path?.trim() || existingOp.path);
  const nextPath = rawNextPath.startsWith('/') ? rawNextPath : `/${rawNextPath}`;

  const rawClone = JSON.parse(JSON.stringify(spec.rawSpec || {})) as {
    paths?: Record<string, Record<string, unknown>>;
  };
  rawClone.paths = rawClone.paths || {};

  const oldPathObj = rawClone.paths[existingOp.path];
  const oldMethodKey = existingOp.method.toLowerCase();
  const movedDef =
    (oldPathObj && typeof oldPathObj[oldMethodKey] === 'object'
      ? (oldPathObj[oldMethodKey] as Record<string, unknown>)
      : {
          operationId: existingOp.operationId,
          summary: existingOp.summary,
          responses: { '200': { description: 'OK' } },
        });

  if (oldPathObj) {
    delete oldPathObj[oldMethodKey];
    if (Object.keys(oldPathObj).length === 0) {
      delete rawClone.paths[existingOp.path];
    }
  }

  // Sync path parameters with {param} placeholders in nextPath
  const newPathParams = Array.from(nextPath.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
  const prevParams = Array.isArray(movedDef.parameters)
    ? (movedDef.parameters as Array<Record<string, unknown>>).filter((p) => p.in !== 'path')
    : [];
  movedDef.parameters = [
    ...newPathParams.map((pName) => ({
      name: pName,
      in: 'path',
      required: true,
      schema: { type: 'string', minLength: 1 },
    })),
    ...prevParams,
  ];

  rawClone.paths[nextPath] = rawClone.paths[nextPath] || {};
  rawClone.paths[nextPath][nextMethod.toLowerCase()] = movedDef;

  return parseOpenApiSpec(rawClone, {
    id: spec.id,
    sourceUrl: spec.sourceUrl,
    baseUrlOverride: spec.baseUrl,
    versionLabel: spec.versionLabel,
  });
}
