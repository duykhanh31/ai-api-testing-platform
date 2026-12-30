import crypto from 'node:crypto';
import { parseOpenApiSpec } from './openapiParser.ts';
import { buildSkillBoundedPrompt } from './skillLoader.ts';
import {
  buildSrsToSwaggerRtm,
  parseSrsDocumentDeterministic,
  stripVietnameseDiacritics,
} from './srsMapper.ts';
import {
  runZeroCostAiStructuredJson,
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
  queryParams?: ScannedFieldSpec[];
  successStatus?: '200' | '201' | '204';
  explicitEndpoint?: boolean;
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
    const trimmed = line.trim();
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const hNorm = normAscii(hMatch[2]);
      if (skipUntilHeadingLevel !== null && level <= skipUntilHeadingLevel) {
        skipUntilHeadingLevel = null;
      }
      if (
        /\b(out of scope|out-of-scope|excluded features?|non-goals?|non goals?|ngoai pham vi|khong thuoc pham vi|checklist edge cases|tuong thich trinh duyet)\b/.test(
          hNorm,
        )
      ) {
        skipUntilHeadingLevel = level;
        continue;
      }
    }
    if (skipUntilHeadingLevel !== null) continue;
    // Skip standalone out-of-scope / excluded feature bullets inside a Scope section
    if (
      /^[-*]\s*\*{0,2}(?:out[\s-]*of[\s-]*scope|excluded\s+features?|non[\s-]*goals?|ngoai\s+pham\s+vi|khong\s+thuoc\s+pham\s+vi)\b/i.test(
        stripVietnameseDiacritics(trimmed),
      )
    ) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

function isGenericSrsHeading(rawHeading: string): boolean {
  const n = normAscii(rawHeading);
  return /^(software requirements specification|srs|dac ta yeu cau phan mem|tai lieu srs|requirements specification)(\s*\(srs\)|\s+srs|\s+danh cho tester.*)?$/.test(
    n,
  );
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
    const verMatch = line.match(/(?:^|\|\s*)\*{0,2}(?:Phiên bản|Phien ban|Version)\s*:\*{0,2}\s*([^|\n]+)/i);
    if (verMatch && !version) {
      version = verMatch[1].replace(/\*+/g, '').trim();
    }
  }

  if (!title) {
    const firstH1 = lines.find((l) => /^#\s+/.test(l.trim()));
    const h1Text = firstH1
      ? firstH1.replace(/^#+\s+/, '').replace(/\s*[—–-]\s*Software Requirements.*$/i, '').trim()
      : '';
    if (h1Text && !isGenericSrsHeading(h1Text)) {
      title = h1Text;
    } else {
      const subtitleH2 = lines.find((l) => {
        const m = l.trim().match(/^##\s+(.+)$/);
        if (!m) return false;
        const text = m[1].trim();
        return !/^\d+\./.test(text) && !isGenericSrsHeading(text);
      });
      if (subtitleH2) {
        title = subtitleH2.trim().replace(/^##\s+/, '').trim();
      } else if (h1Text) {
        title = h1Text;
      }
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
  moduleTag?: string;
  isWrapper?: boolean;
}

function extractFunctionalSections(cleanText: string): FunctionalSection[] {
  const lines = cleanText.split('\n');
  const sections: FunctionalSection[] = [];
  let cur: FunctionalSection | null = null;
  let inMajorFunctionalChapter = false;
  let currentModuleHeading: string | undefined;

  const flushCur = () => {
    if (!cur) return;
    if (!cur.isWrapper || cur.body.trim().length > 0) {
      sections.push({
        code: cur.code,
        title: cur.title,
        body: cur.body,
        moduleTag: cur.moduleTag,
      });
    }
    cur = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    const frHeading = line.match(/^#{2,4}\s+((?:FR|REQ|UC|US|API)-[A-Z0-9_-]+)\s*[:\-–—]\s*(.+)$/i);
    if (frHeading) {
      flushCur();
      cur = {
        code: frHeading[1].toUpperCase(),
        title: frHeading[2].trim(),
        body: '',
        moduleTag: currentModuleHeading,
      };
      continue;
    }

    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      flushCur();
      currentModuleHeading = undefined;
      const hNorm = normAscii(h2[1]);
      inMajorFunctionalChapter =
        /\b(yeu cau chuc nang|functional requirements|business requirements|api requirements|specific requirements|system features|rest api|endpoints?)\b/.test(
          hNorm,
        );
      continue;
    }

    // H4 explicit REST endpoint heading (e.g., #### `POST /api/v1/tasks`)
    const h4Endpoint = line.match(
      /^####\s+\*{0,2}`?(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9._~/{}-]+)`?\*{0,2}(?:\s*[:\-–—]\s*(.*))?$/i,
    );
    if (h4Endpoint && !h4Endpoint[2].includes('*')) {
      flushCur();
      const epPath = h4Endpoint[2].replace(/[`)\],.;:*'"]+$/, '');
      cur = {
        code: `API-${String(sections.length + 1).padStart(2, '0')}`,
        title: `${h4Endpoint[1].toUpperCase()} ${epPath}${h4Endpoint[3] ? ` — ${h4Endpoint[3].trim()}` : ''}`,
        body: '',
        moduleTag: currentModuleHeading,
      };
      continue;
    }

    // H3 subsection heading — MUST be checked BEFORE `if (cur)` so 3.2/3.3/3.4 never get swallowed into 3.1
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      flushCur();
      if (inMajorFunctionalChapter) {
        const h3Title = h3[1].trim();
        currentModuleHeading = h3Title.replace(/^\d+(?:\.\d+)*\.?\s*/, '').trim() || h3Title;
        cur = {
          code: `FR-${String(sections.length + 1).padStart(2, '0')}`,
          title: h3Title,
          body: '',
          moduleTag: currentModuleHeading,
          isWrapper: true,
        };
      }
      continue;
    }

    // Bulleted REQ-/FR-/UC-/US-/API- requirement item or direct HTTP endpoint bullet inside functional chapters
    if (inMajorFunctionalChapter || cur) {
      const bulletReq = line.match(
        /^[-*]\s*\*{0,2}((?:FR|REQ|UC|US|API)-[A-Z0-9_-]+)\*{0,2}\s*[:\-–—]\*{0,2}\s*(.+)$/i,
      );
      if (bulletReq) {
        flushCur();
        const rest = bulletReq[2].trim();
        cur = {
          code: bulletReq[1].toUpperCase(),
          title: rest,
          body: rest,
          moduleTag: currentModuleHeading,
        };
        continue;
      }

      const bulletEp = line.match(
        /^[-*]\s*\*{0,2}`?(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9._~/{}-]+)`?\*{0,2}(?:\s*[:\-–—]\s*(.*))?$/i,
      );
      if (bulletEp && !bulletEp[2].includes('*')) {
        flushCur();
        const epPath = bulletEp[2].replace(/[`)\],.;:*'"]+$/, '');
        cur = {
          code: `API-${String(sections.length + 1).padStart(2, '0')}`,
          title: `${bulletEp[1].toUpperCase()} ${epPath}${bulletEp[3] ? ` — ${bulletEp[3].trim()}` : ''}`,
          body: line,
          moduleTag: currentModuleHeading,
        };
        continue;
      }
    }

    if (cur) {
      if (cur.isWrapper && !cur.body) {
        // Ignore blank lines or IEEE 830 boilerplate subheadings like "#### 3.1.1 Description" on an empty wrapper
        if (!line || /^####\s+(?:\d+(?:\.\d+)*\.?\s*)?(?:description|functional requirements|overview)\b/i.test(line)) {
          continue;
        }
        // If we hit a non-boilerplate line under a wrapper, check if it's a descriptive sentence vs real requirement
        if (/^\*This section details/i.test(line)) continue;
      }
      cur.body += (cur.body ? '\n' : '') + line;
    }
  }
  flushCur();
  return sections;
}

function singularizeSegment(seg: string): string {
  const s = seg.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return 'item';
  if (s.endsWith('ies') && s.length > 4) return s.slice(0, -3) + 'y';
  if (s.endsWith('ses') || s.endsWith('ches') || s.endsWith('shes') || s.endsWith('xes')) return s.slice(0, -2);
  if (s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us') && s.length > 2) return s.slice(0, -1);
  return s;
}

function inferPathResourceMeta(
  rawPath: string,
  method: HttpMethod,
  fallbackTag?: string,
): {
  operationId: string;
  domain: string;
  tag: string;
  responseIdField?: string;
} {
  const segs = rawPath.split('/').filter((s) => s && !/^api$|^v\d+$/i.test(s));
  const nonParamSegs = segs.filter((s) => !s.startsWith('{'));
  const pathSlug = nonParamSegs.join('_').replace(/[^a-zA-Z0-9_]/g, '_') || 'endpoint';
  const operationId = `${method.toLowerCase()}_${pathSlug}`.replace(/_+/g, '_').replace(/^_|_$/g, '');

  const primarySeg = nonParamSegs[0] || 'items';
  const lastSeg = nonParamSegs[nonParamSegs.length - 1] || primarySeg;
  const domain = singularizeSegment(primarySeg);
  const tag = fallbackTag?.trim() || primarySeg[0].toUpperCase() + primarySeg.slice(1);

  if (/\/(login|signin|token|authenticate)$/i.test(rawPath)) {
    return { operationId, domain: 'auth', tag: fallbackTag || 'Authentication', responseIdField: 'token' };
  }
  if (/\/(register|signup)$/i.test(rawPath)) {
    return { operationId, domain: 'auth', tag: fallbackTag || 'Authentication', responseIdField: 'userId' };
  }

  const paramMatch = rawPath.match(/\{([^}]+)\}/);
  const responseIdField = paramMatch ? paramMatch[1] : `${domain}Id`;
  return { operationId, domain, tag, responseIdField };
}

function parseInlineFieldsFromText(
  text: string,
  method: HttpMethod,
  rawPath: string,
): ScannedFieldSpec[] {
  const pathParams = new Set(Array.from(rawPath.matchAll(/\{([^}]+)\}/g)).map((m) => m[1].toLowerCase()));
  const fields: ScannedFieldSpec[] = [];
  const seen = new Set<string>();
  const isQueryMode = method === 'GET' || method === 'DELETE';

  const inlinePattern = /`([a-zA-Z_][a-zA-Z0-9_]*)`\s*\(([^)]+)\)/g;
  let match: RegExpExecArray | null;

  while ((match = inlinePattern.exec(text)) !== null) {
    const name = match[1].trim();
    const rawSpec = match[2].trim();
    if (!name || seen.has(name.toLowerCase()) || pathParams.has(name.toLowerCase())) continue;
    if (/^(GET|POST|PUT|PATCH|DELETE)$/i.test(name)) continue;

    const specNorm = normAscii(rawSpec);
    const looksLikeFieldSchema =
      /\b(string|integer|int|number|float|decimal|boolean|bool|email|date|uuid|enum|required|optional|min|max|chars?|characters?|digits?|bat buoc|so nguyen)\b|\d+\s*(?:\.\.|–|—|-)\s*\d+/.test(
        specNorm,
      );
    if (!looksLikeFieldSchema) continue;

    const type: ScannedFieldSpec['type'] = /\b(integer|int|so nguyen)\b/.test(specNorm)
      ? 'integer'
      : /\b(number|float|decimal|so thuc)\b/.test(specNorm)
        ? 'number'
        : /\b(boolean|bool)\b/.test(specNorm)
          ? 'boolean'
          : 'string';

    let format: string | undefined;
    if (type === 'string') {
      if (/\bemail\b/.test(specNorm) || name.toLowerCase() === 'email') format = 'email';
      else if (/\b(iso\s*8601|date-time|datetime)\b/.test(specNorm)) format = 'date-time';
      else if (/\bdate\b/.test(specNorm)) format = 'date';
      else if (/\buuid\b/.test(specNorm)) format = 'uuid';
    }

    let enumValues: string[] | undefined;
    const enumMatch = rawSpec.match(/enum\s*:\s*([^;]+)/i);
    if (enumMatch) {
      const vals = enumMatch[1]
        .split(',')
        .map((v) => v.replace(/[`'"]/g, '').trim())
        .filter((v) => v.length > 0 && !/^(required|optional)$/i.test(v));
      if (vals.length > 0) enumValues = vals;
    }

    let minimum: number | undefined;
    let maximum: number | undefined;
    let minLength: number | undefined;
    let maxLength: number | undefined;

    const minMatch = rawSpec.match(/\bmin(?:imum|length)?\s*[:=]?\s*(\d+)/i);
    const maxMatch = rawSpec.match(/\bmax(?:imum|length)?\s*[:=]?\s*(\d+)/i);
    const rangeMatch = !minMatch && !maxMatch ? rawSpec.match(/(\d+)\s*(?:\.\.|–|—|-|to|den)\s*(\d+)/i) : null;

    if (type === 'integer' || type === 'number') {
      if (minMatch) minimum = Number(minMatch[1]);
      if (maxMatch) maximum = Number(maxMatch[1]);
      if (rangeMatch) {
        minimum = Number(rangeMatch[1]);
        maximum = Number(rangeMatch[2]);
      }
    } else if (type === 'string') {
      if (minMatch) minLength = Number(minMatch[1]);
      if (maxMatch) maxLength = Number(maxMatch[1]);
      if (rangeMatch) {
        minLength = Number(rangeMatch[1]);
        maxLength = Number(rangeMatch[2]);
      }
    }

    const explicitRequired = /\b(required|bat buoc|mandatory)\b/.test(specNorm);
    const explicitOptional = /\b(optional|khong bat buoc)\b/.test(specNorm);
    const required = isQueryMode
      ? explicitRequired && !explicitOptional
      : explicitRequired || (Boolean(enumValues) && !explicitOptional);

    if (type === 'string' && required && minLength === undefined && !format && !enumValues) {
      minLength = 1;
    }

    seen.add(name.toLowerCase());
    fields.push({
      name,
      label: name,
      type,
      format,
      required,
      minimum,
      maximum,
      minLength,
      maxLength,
      enum: enumValues,
      domains: [],
    });
  }

  // Fallback for login endpoints written like: Authenticate credentials (`email`, `password`)
  if (!isQueryMode && fields.length === 0 && /\/(login|signin|authenticate)$/i.test(rawPath)) {
    fields.push(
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
    );
  }

  // Also parse simple JSON request body code blocks (common in GitHub H4 REST API SRS docs)
  if (!isQueryMode && fields.length === 0) {
    const jsonBlock = text.match(/```json\s*([\s\S]*?)```/i);
    if (jsonBlock) {
      try {
        const parsed = JSON.parse(jsonBlock[1]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (seen.has(k.toLowerCase()) || pathParams.has(k.toLowerCase())) continue;
            const t: ScannedFieldSpec['type'] =
              typeof v === 'number'
                ? Number.isInteger(v)
                  ? 'integer'
                  : 'number'
                : typeof v === 'boolean'
                  ? 'boolean'
                  : 'string';
            seen.add(k.toLowerCase());
            fields.push({
              name: k,
              label: k,
              type: t,
              format:
                t === 'string' && /email/i.test(k)
                  ? 'email'
                  : t === 'string' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)
                    ? 'date-time'
                    : undefined,
              required: true,
              minLength: t === 'string' && !/email|date/i.test(k) ? 1 : undefined,
              domains: [],
            });
          }
        }
      } catch {
        // Ignore non-JSON examples
      }
    }
  }

  return fields;
}

function extractExplicitEndpointFromSection(
  sec: FunctionalSection,
): { method: HttpMethod; path: string } | null {
  const endpointLine = sec.body.match(/[-*]\s*\*\*Endpoint:\*\*\s*`?(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+?)`?(?:\s|$)/i);
  if (endpointLine) {
    const p = endpointLine[2].replace(/[`)\],.;:*'"]+$/, '');
    if (p.length > 1 && !p.includes('*')) {
      return { method: endpointLine[1].toUpperCase() as HttpMethod, path: p };
    }
  }

  // Match explicit `METHOD /path` in title or opening line (skip multi-action VNPay/cart user stories)
  const titleNorm = normAscii(sec.title);
  const bodyNorm = normAscii(sec.body);
  const epRegex = /(?:^|[\s(`"'*])(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9._~/{}-]+)/i;

  const titleMatch = sec.title.match(epRegex);
  if (titleMatch) {
    const p = titleMatch[2].replace(/[`)\],.;:*'"]+$/, '');
    if (p.length > 1 && !p.includes('*')) {
      return { method: titleMatch[1].toUpperCase() as HttpMethod, path: p };
    }
  }

  const isMultiActionStory =
    /\b(gio hang|cart)\b/.test(titleNorm) ||
    (/\b(don hang|dat hang|checkout|order)\b/.test(titleNorm) && /\b(vnpay|ipn|callback)\b/.test(bodyNorm));
  if (!isMultiActionStory) {
    const firstNonEmptyLine = sec.body.split('\n').map((l) => l.trim()).find(Boolean) || '';
    const lineMatch = firstNonEmptyLine.match(epRegex);
    if (lineMatch) {
      const p = lineMatch[2].replace(/[`)\],.;:*'"]+$/, '');
      if (p.length > 1 && !p.includes('*')) {
        return { method: lineMatch[1].toUpperCase() as HttpMethod, path: p };
      }
    }
  }

  return null;
}

function inferEndpointAuthAndStatuses(
  fullText: string,
  method: HttpMethod,
  rawPath: string,
  roleHints: { has401: boolean; has403: boolean },
): {
  requiresAuth: boolean;
  has403: boolean;
  has404: boolean;
  has409: boolean;
  successStatus: '200' | '201' | '204';
} {
  const norm = normAscii(fullText);

  const isPublicPath = /\/(login|signin|register|signup|callback|health|ping)$/i.test(rawPath);
  const explicitlyPublic = /\b(public endpoint|public api|no auth|unauthenticated allowed)\b/.test(norm);
  const explicitlyProtected =
    /\b(requires? (?:a valid )?(?:bearer|jwt|auth)|bearer jwt|authenticated (?:users?|guests?)|401\s+if\s+unauthenticated|jwt token is missing)\b/.test(
      norm,
    );

  const requiresAuth =
    isPublicPath || explicitlyPublic
      ? false
      : explicitlyProtected
        ? true
        : roleHints.has401 && !/products?$/i.test(rawPath);

  const has403 = requiresAuth && (/\b(403|forbidden)\b/.test(norm) || roleHints.has403);
  const has404 = /\{[^}]+\}/.test(rawPath) || /\b(404|not found)\b/.test(norm);
  const has409 = /\b(409|conflict|already exists|already cancelled|duplicate|het hang|trung|double|da huy|cannot|khong the chuyen nguoc)\b/.test(
    norm,
  );

  let successStatus: '200' | '201' | '204' =
    method === 'POST' && !/cancel|callback|login|signin|coupons|process/i.test(rawPath) ? '201' : '200';
  if (/\b204\b/.test(norm)) successStatus = '204';
  else if (/\b201\b/.test(norm)) successStatus = '201';
  else if (/\b200\b/.test(norm)) successStatus = '200';

  return { requiresAuth, has403, has404, has409, successStatus };
}

function formatCleanSummary(raw: string, maxLen = 80): string {
  let cleaned = raw
    .replace(/`+/g, '')
    .replace(/\*{1,2}/g, '')
    .replace(
      /\s*\((?:[^)]*\b(?:string|integer|int|number|boolean|required|optional|enum\s*:|valid email|date string|min\s+\d|max\s+\d|\d+\s*\.\.\s*\d)[^)]*)\)/gi,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();

  const beforeReturn = cleaned.replace(/\.\s+(?:Return|Returns|Reject|Trả về)\b.*$/i, '').trim();
  if (beforeReturn.length >= 18) {
    cleaned = beforeReturn;
  }

  cleaned = cleaned.replace(/[,;:\s]+$/, '');
  if (cleaned.length <= maxLen) return cleaned;

  const cut = cleaned.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const safeCut = lastSpace >= Math.floor(maxLen * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${safeCut.replace(/[,;:\s]+$/, '')}…`;
}

function buildDefaultLoginFields(): ScannedFieldSpec[] {
  return [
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
  ];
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
  if (/\b(phieu muon|muon sach|muon tra|loan|borrow)\b/.test(norm)) {
    return { domain: 'loan', pluralPath: '/loans', tag: 'Loans & Borrowing', idParam: 'loanId' };
  }
  if (/\b(sach|thu vien|book|library)\b/.test(norm)) {
    return { domain: 'book', pluralPath: '/books', tag: 'Books & Library', idParam: 'bookId' };
  }
  if (/\b(dat phong|khach san|phong|booking|reservation|hotel|room)\b/.test(norm)) {
    return { domain: 'booking', pluralPath: '/bookings', tag: 'Bookings & Rooms', idParam: 'bookingId' };
  }
  if (/\b(giao dich|hoa don|payment|invoice)\b/.test(norm)) {
    return { domain: 'payment', pluralPath: '/payments', tag: 'Payments', idParam: 'paymentId' };
  }
  if (/\b(nhan vien|employee|staff)\b/.test(norm)) {
    return { domain: 'employee', pluralPath: '/employees', tag: 'Employees', idParam: 'employeeId' };
  }
  if (/\b(lich hen|lich kham|benh nhan|appointment|patient)\b/.test(norm)) {
    return { domain: 'appointment', pluralPath: '/appointments', tag: 'Appointments', idParam: 'appointmentId' };
  }
  if (/\b(cong viec|nhiem vu|task|todo)\b/.test(norm)) {
    return { domain: 'task', pluralPath: '/tasks', tag: 'Tasks', idParam: 'taskId' };
  }
  if (/\b(nguoi dung|tai khoan|user|account|dang nhap|login)\b/.test(norm)) {
    return { domain: 'user', pluralPath: '/users', tag: 'Users & Auth', idParam: 'userId' };
  }
  const words = norm
    .split(/[^a-z0-9]+/)
    .filter(
      (w) =>
        w.length >= 4 &&
        !/^(quan|chuc|nang|system|shall|must|should|allow|phep|duoc|khong|nguoi|dung|danh|kiem|them|xoa|cap|nhat|thao|buoc|dang|nhap|theo|khoa|moi|vao|kho|ban|doc|thu|vien|truc|tuyen|hoac|bang|tren|duoi|phan|mem|yeu|cau)$/.test(
          w,
        ),
    );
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
      const explicitEp = extractExplicitEndpointFromSection(sec);
      const bodyIdMatch = /^API-\d+$/.test(sec.code)
        ? sec.body.match(/[-*]\s*\*\*ID:\*\*\s*`?((?:FR|REQ|UC|US|API)-[A-Z0-9_-]+)`?/i)
        : null;
      const reqCode = bodyIdMatch ? bodyIdMatch[1].toUpperCase() : sec.code;
      const info = inferDomainSlug(sec.title || full);

      // Skip cross-cutting error-handling / non-functional sections that do not define an API endpoint
      if (
        !explicitEp &&
        /\b(error handling|standardized error|non-functional|performance|reliability|logging|monitoring|observability)\b/.test(
          normAscii(sec.title),
        )
      ) {
        continue;
      }

      srsRequirements.push({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: reqCode,
        title: sec.title.slice(0, 120),
        module: sec.moduleTag || info.tag,
        description: sec.body.slice(0, 260).replace(/\s+/g, ' ').trim() || sec.title,
        expectedMethod: explicitEp ? explicitEp.method : undefined,
        expectedPathPattern: explicitEp ? explicitEp.path : undefined,
        businessRules: [sec.title],
        priority: 'HIGH',
        extractionSource: 'STRUCTURED',
      });

      // 1. Explicit REST Endpoint declaration (IEEE 830 bullets, `- **Endpoint:**`, or H4 endpoint headings)
      if (explicitEp) {
        const { method, path: rawPath } = explicitEp;
        const pathMeta = inferPathResourceMeta(rawPath, method, sec.moduleTag || info.tag);
        const authStatus = inferEndpointAuthAndStatuses(full, method, rawPath, roleHints);
        const inlineFields = parseInlineFieldsFromText(full, method, rawPath);
        const isQueryMethod = method === 'GET' || method === 'DELETE';
        const bodyFields = isQueryMethod
          ? []
          : inlineFields.length > 0
            ? inlineFields
            : fieldsForDomain(pathMeta.domain).length > 0
              ? fieldsForDomain(pathMeta.domain)
              : fieldsForDomain(info.domain);
        const queryParams = isQueryMethod ? inlineFields : [];
        const cleanTitle = sec.title
          .replace(/`?(?:GET|POST|PUT|PATCH|DELETE)\s+\/[^\s`]+`?\s*(?:[—–-]\s*)?/i, '')
          .trim();

        addDraft({
          operationId: pathMeta.operationId,
          method,
          path: rawPath,
          summary: `${reqCode}: ${formatCleanSummary(cleanTitle || `${method} ${rawPath}`)}`,
          description: sec.body.slice(0, 320).replace(/\s+/g, ' ').trim() || sec.title,
          tag: pathMeta.tag,
          reqCode,
          domain: pathMeta.domain,
          requiresAuth: authStatus.requiresAuth,
          has403: authStatus.has403,
          has404: authStatus.has404,
          has409: authStatus.has409,
          fields: bodyFields,
          queryParams,
          successStatus: authStatus.successStatus,
          explicitEndpoint: true,
          responseIdField: pathMeta.responseIdField,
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
        summary: `${sec.code}: ${formatCleanSummary(sec.title)}`,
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
    // Skip cross-cutting auth policy bullets (roleHints.has401 already captures 401 and ensureAuthLoginDraftIfProtected adds POST /auth/login)
    if (
      !req.expectedPathPattern &&
      /\b(bat buoc dang nhap|yeu cau dang nhap|requires? authentication|requires? login)\b/.test(norm) &&
      !/\b(tra ve token|return.*token|endpoint)\b/.test(norm)
    ) {
      continue;
    }

    const info = inferDomainSlug(full);
    const has409 = /\b(409|conflict|trung|duplicate|het hang|lan thu hai|lan hai)\b/.test(norm);
    let method: HttpMethod = req.expectedMethod || 'GET';
    let path = req.expectedPathPattern || info.pluralPath;
    const hasCreateVerb = /\b(tao|them|dang ky|khoi tao|dat|muon|ap ma|upload|record|add|create|register|place|apply|book|borrow)\b/.test(norm);
    const hasCancelVerb = /\b(huy|cancel)\b/.test(norm);

    if (!req.expectedPathPattern) {
      if (/\b(dang nhap|login)\b/.test(norm)) {
        method = 'POST';
        path = '/auth/login';
      } else if (hasCancelVerb) {
        if (hasCreateVerb) {
          const createFields = fieldsForDomain(info.domain);
          addDraft({
            operationId: `post_${info.domain}_${req.code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
            method: 'POST',
            path: info.pluralPath,
            summary: `${req.code}: ${formatCleanSummary(req.title)}`,
            description: req.description,
            tag: req.module !== 'General' ? req.module : info.tag,
            reqCode: req.code,
            domain: info.domain,
            requiresAuth: roleHints.has401,
            has403: roleHints.has403,
            has404: false,
            has409,
            fields:
              createFields.length > 0
                ? createFields
                : [{ name: 'name', label: 'Name', type: 'string', required: true, minLength: 1, maxLength: 100, domains: [info.domain] }],
            responseIdField: info.idParam,
          });
        }
        method = 'POST';
        path = `${info.pluralPath}/{${info.idParam}}/cancel`;
      } else if (/\b(xoa|delete|remove)\b/.test(norm)) {
        method = 'DELETE';
        path = `${info.pluralPath}/{${info.idParam}}`;
      } else if (/\b(cap nhat|sua|update|edit|set)\b/.test(norm)) {
        method = 'PUT';
        path = `${info.pluralPath}/{${info.idParam}}`;
      } else if (hasCreateVerb) {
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

    const isLoginEndpoint = /\/(login|signin|authenticate)$/i.test(path);
    const isCancelEndpoint = method === 'POST' && path.endsWith('/cancel');
    const dFields = fieldsForDomain(info.domain);
    const opBase = `${method.toLowerCase()}_${path
      .split('/')
      .filter((s) => s && !s.startsWith('{') && !/^api$|^v\d+$/i.test(s))
      .join('_')}`;

    addDraft({
      operationId: `${opBase}_${req.code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      method: isLoginEndpoint ? 'POST' : method,
      path,
      summary: `${req.code}: ${formatCleanSummary(req.title)}`,
      description: req.description,
      tag: isLoginEndpoint ? 'Authentication' : req.module !== 'General' ? req.module : info.tag,
      reqCode: req.code,
      domain: isLoginEndpoint ? 'auth' : info.domain,
      requiresAuth: !isLoginEndpoint && roleHints.has401,
      has403: !isLoginEndpoint && roleHints.has403,
      has404: !isLoginEndpoint && (/\{[^}]+\}/.test(path) || (req.expectedStatuses ?? []).includes(404)),
      has409: !isLoginEndpoint && (has409 || isCancelEndpoint || (req.expectedStatuses ?? []).includes(409)),
      fields: isLoginEndpoint
        ? buildDefaultLoginFields()
        : method === 'GET' || method === 'DELETE' || isCancelEndpoint
          ? []
          : dFields.length > 0
            ? dFields
            : [{ name: 'name', label: 'Name', type: 'string', required: true, minLength: 1, maxLength: 100, domains: [info.domain] }],
      responseIdField: isLoginEndpoint ? 'token' : info.idParam,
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
    fields: buildDefaultLoginFields(),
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

    if (Array.isArray(d.queryParams) && d.queryParams.length > 0) {
      for (const qp of d.queryParams) {
        const qSchema: Record<string, unknown> = { type: qp.type };
        if (qp.format) qSchema.format = qp.format;
        if (qp.pattern) qSchema.pattern = qp.pattern;
        if (qp.minimum !== undefined) qSchema.minimum = qp.minimum;
        if (qp.maximum !== undefined) qSchema.maximum = qp.maximum;
        if (qp.minLength !== undefined) qSchema.minLength = qp.minLength;
        if (qp.maxLength !== undefined) qSchema.maxLength = qp.maxLength;
        if (qp.enum && qp.enum.length > 0) qSchema.enum = qp.enum;
        parameters.push({
          name: qp.name,
          in: 'query',
          required: qp.required,
          schema: qSchema,
        });
      }
    } else if (d.method === 'GET' && !pathParamNames.length && /product|catalog|pet/i.test(d.domain)) {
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

    const successCode =
      d.successStatus ||
      (d.method === 'POST' && !/cancel|callback|login|signin|coupons|process/i.test(pathKey) ? '201' : '200');
    const respProps: Record<string, unknown> = {
      ...(d.responseIdField ? { [d.responseIdField]: { type: 'string' } } : { ok: { type: 'boolean' } }),
      ...Object.fromEntries(
        Object.entries(reqProps).slice(0, 4).map(([k, v]) => [k, v]),
      ),
    };

    const responses: Record<string, unknown> =
      successCode === '204'
        ? { '204': { description: 'No Content' } }
        : {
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

async function enhanceUnstructuredSrsWithAi(
  cleanText: string,
  deterministicDrafts: ScannedEndpointDraft[],
  aiOptions?: ZeroCostAiCallOptions,
): Promise<{ title?: string; drafts: ScannedEndpointDraft[] } | null> {
  const hasExplicitOrRichDomain = deterministicDrafts.some(
    (d) => d.explicitEndpoint || ['cart', 'coupon', 'order'].includes(d.domain),
  );
  if (hasExplicitOrRichDomain) return null;

  const hasAiConfigured = Boolean(
    (aiOptions?.apiKeys && aiOptions.apiKeys.length > 0) ||
      aiOptions?.apiKey?.trim() ||
      aiOptions?.openAiBaseUrl?.trim(),
  );
  if (!hasAiConfigured || !aiOptions) return null;

  try {
    const contentHash = crypto.createHash('sha256').update(cleanText.slice(0, 12000)).digest('hex').slice(0, 16);
    const skillPrompt = buildSkillBoundedPrompt(
      'qa-srs-mapper',
      {
        task: 'Extract concrete REST API endpoints, request fields, query parameters, auth flags, and HTTP statuses from this prose SRS document.',
        srsDocument: cleanText.slice(0, 10000),
      },
      [
        'Return strictly valid JSON matching the object schema { projectTitle?, endpoints: [...] }.',
        'Ignore Out-of-Scope / Excluded features and wildcard role descriptions like /admin/*.',
        'Use concrete REST paths starting with "/" and valid HTTP methods (GET, POST, PUT, PATCH, DELETE).',
      ],
    );

    const aiRes = await runZeroCostAiStructuredJson(
      skillPrompt.prompt,
      {
        type: 'object',
        required: ['endpoints'],
        properties: {
          projectTitle: { type: 'string' },
          endpoints: {
            type: 'array',
            items: {
              type: 'object',
              required: ['method', 'path', 'summary'],
              properties: {
                reqCode: { type: 'string' },
                method: { type: 'string' },
                path: { type: 'string' },
                summary: { type: 'string' },
                tag: { type: 'string' },
                requiresAuth: { type: 'boolean' },
                successStatus: { type: 'string' },
                has403: { type: 'boolean' },
                has404: { type: 'boolean' },
                has409: { type: 'boolean' },
                queryParams: { type: 'array', items: { type: 'object' } },
                bodyFields: { type: 'array', items: { type: 'object' } },
              },
            },
          },
        },
      },
      {
        ...aiOptions,
        timeoutMs: aiOptions.timeoutMs ?? 20000,
        cacheKey: `srs_api_scan:${skillPrompt.skillHash}:${contentHash}`,
        operationHash: contentHash,
      },
    );

    const parsed = JSON.parse(aiRes.text) as {
      projectTitle?: string;
      endpoints?: Array<{
        reqCode?: string;
        method?: string;
        path?: string;
        summary?: string;
        tag?: string;
        requiresAuth?: boolean;
        successStatus?: string;
        has403?: boolean;
        has404?: boolean;
        has409?: boolean;
        queryParams?: Array<Partial<ScannedFieldSpec>>;
        bodyFields?: Array<Partial<ScannedFieldSpec>>;
      }>;
    };
    if (!Array.isArray(parsed.endpoints) || parsed.endpoints.length === 0) return null;

    const validMethods = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
    const sanitizeField = (f: Partial<ScannedFieldSpec>): ScannedFieldSpec | null => {
      if (!f || typeof f.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(f.name)) return null;
      const t =
        f.type === 'integer' || f.type === 'number' || f.type === 'boolean' || f.type === 'string'
          ? f.type
          : 'string';
      return {
        name: f.name,
        label: f.label || f.name,
        type: t,
        format: typeof f.format === 'string' ? f.format : undefined,
        required: Boolean(f.required),
        minimum: typeof f.minimum === 'number' ? f.minimum : undefined,
        maximum: typeof f.maximum === 'number' ? f.maximum : undefined,
        minLength: typeof f.minLength === 'number' ? f.minLength : undefined,
        maxLength: typeof f.maxLength === 'number' ? f.maxLength : undefined,
        enum: Array.isArray(f.enum) ? f.enum.map(String).filter(Boolean) : undefined,
        domains: [],
      };
    };

    const aiDrafts: ScannedEndpointDraft[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < parsed.endpoints.length; i += 1) {
      const ep = parsed.endpoints[i];
      const method = String(ep.method || '').toUpperCase() as HttpMethod;
      const rawPath = String(ep.path || '').trim();
      if (!validMethods.has(method) || !rawPath.startsWith('/') || rawPath.length < 2 || rawPath.includes('*')) {
        continue;
      }
      const normKey = `${method} ${rawPath.replace(/\{[^}]+\}/g, '{id}').toLowerCase()}`;
      if (seen.has(normKey)) continue;
      seen.add(normKey);

      const pathMeta = inferPathResourceMeta(rawPath, method, ep.tag);
      const reqCode = ep.reqCode?.trim() || `REQ-${String(i + 1).padStart(3, '0')}`;
      const successStatus =
        ep.successStatus === '200' || ep.successStatus === '201' || ep.successStatus === '204'
          ? ep.successStatus
          : undefined;
      aiDrafts.push({
        operationId: pathMeta.operationId,
        method,
        path: rawPath,
        summary: `${reqCode}: ${(ep.summary || `${method} ${rawPath}`).slice(0, 100)}`,
        description: ep.summary || `${method} ${rawPath}`,
        tag: pathMeta.tag,
        reqCode,
        domain: pathMeta.domain,
        requiresAuth: Boolean(ep.requiresAuth) && !/\/(login|signin|register|signup)$/i.test(rawPath),
        has403: Boolean(ep.has403),
        has404: Boolean(ep.has404) || /\{[^}]+\}/.test(rawPath),
        has409: Boolean(ep.has409),
        fields:
          method === 'GET' || method === 'DELETE'
            ? []
            : (ep.bodyFields ?? []).map(sanitizeField).filter((x): x is ScannedFieldSpec => Boolean(x)),
        queryParams:
          method === 'GET' || method === 'DELETE'
            ? (ep.queryParams ?? []).map(sanitizeField).filter((x): x is ScannedFieldSpec => Boolean(x))
            : [],
        successStatus,
        explicitEndpoint: true,
        responseIdField: pathMeta.responseIdField,
      });
    }

    if (aiDrafts.length === 0) return null;
    return {
      title: typeof parsed.projectTitle === 'string' && parsed.projectTitle.trim() ? parsed.projectTitle.trim() : undefined,
      drafts: aiDrafts,
    };
  } catch {
    return null;
  }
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
  const aiEnhanced = await enhanceUnstructuredSrsWithAi(cleanText, rawScanned.drafts, params.aiOptions);
  const effectiveTitle = params.title?.trim() || aiEnhanced?.title || meta.title;
  const drafts = ensureAuthLoginDraftIfProtected(aiEnhanced?.drafts ?? rawScanned.drafts);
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
    { title: effectiveTitle, version: meta.version, baseUrl },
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
    title: `${effectiveTitle} (SRS)`,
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
