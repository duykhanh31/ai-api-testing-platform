import crypto from 'node:crypto';
import { validateTestCaseContract } from './contractValidator.ts';
import { buildSkillBoundedPrompt } from './skillLoader.ts';
import {
  buildDependencyFootprint,
  buildValidBody,
  computeOperationSchemaHash,
  runZeroCostAiStructuredJson,
  toTemplatedPath,
} from './testGenerator.ts';
import type {
  ExecutionStep,
  HttpMethod,
  ParsedOperation,
  PrerequisiteRecipe,
  RtmConfidence,
  RtmMappingRow,
  SpecRecord,
  SrsCoverageReport,
  SrsDocumentRecord,
  SrsRequirement,
  SrsRuleCheckSpec,
  TestAssertion,
  TestCase,
  TestCategory,
  VariableExtraction,
} from '../../../shared/types.ts';

const VALID_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const CAT_SHORT: Record<TestCategory, string> = {
  POSITIVE: 'POS',
  NEGATIVE: 'NEG',
  BOUNDARY: 'BND',
  STATEFUL: 'STF',
  SECURITY: 'SEC',
};

export interface QuickBusinessRuleInput {
  kind: 'SUM_EQUALS' | 'PRODUCT_EQUALS' | 'STATE_409_AFTER' | 'FIELD_EQUALS' | 'FIELD_GTE';
  targetPath?: string;
  arrayPath?: string;
  itemValuePath?: string;
  leftPath?: string;
  rightPath?: string;
  postSetupOperationId?: string;
  expectedValue?: unknown;
  expectedStatus?: number;
  description?: string;
}

export function buildRuleCheckFromQuickRule(
  reqCode: string,
  input: QuickBusinessRuleInput,
): SrsRuleCheckSpec {
  const shortId = `${input.kind}_${crypto.randomUUID().slice(0, 5).toUpperCase()}`;
  if (input.kind === 'STATE_409_AFTER') {
    const postOp = input.postSetupOperationId || '';
    return {
      id: shortId,
      description:
        input.description?.trim() ||
        `Reject call after "${postOp}" state transition with HTTP ${input.expectedStatus ?? 409}`,
      category: 'STATEFUL',
      istqbTechnique: 'STATE_TRANSITION',
      expectedStatus: input.expectedStatus ?? 409,
      postSetupOperationId: postOp || undefined,
    };
  }
  if (input.kind === 'SUM_EQUALS') {
    const target = input.targetPath || '$.totalAmount';
    const arr = input.arrayPath || '$.items';
    const itemVal = input.itemValuePath || '$.lineTotal';
    return {
      id: shortId,
      description: input.description?.trim() || `Verify ${target} equals sum of ${arr}[*].${itemVal.replace(/^\$\.?/, '')}`,
      category: 'POSITIVE',
      istqbTechnique: 'DECISION_TABLE',
      expectedStatus: input.expectedStatus ?? 200,
      assertions: [
        {
          type: 'SUM_EQUALS',
          target,
          expected: [arr, itemVal],
          description: `[${reqCode}] ${target} = sum(${arr}, ${itemVal})`,
        },
      ],
    };
  }
  if (input.kind === 'PRODUCT_EQUALS') {
    const target = input.targetPath || '$.items[0].lineTotal';
    const left = input.leftPath || '$.items[0].quantity';
    const right = input.rightPath || '$.items[0].unitPrice';
    return {
      id: shortId,
      description: input.description?.trim() || `Verify ${target} = ${left} * ${right}`,
      category: 'POSITIVE',
      istqbTechnique: 'DECISION_TABLE',
      expectedStatus: input.expectedStatus ?? 200,
      assertions: [
        {
          type: 'PRODUCT_EQUALS',
          target,
          expected: [left, right],
          description: `[${reqCode}] ${target} = ${left} * ${right}`,
        },
      ],
    };
  }
  if (input.kind === 'FIELD_GTE') {
    const target = input.targetPath || '$.quantity';
    const minVal = typeof input.expectedValue === 'number' ? input.expectedValue : Number(input.expectedValue ?? 1);
    return {
      id: shortId,
      description: input.description?.trim() || `Verify ${target} >= ${minVal}`,
      category: 'POSITIVE',
      istqbTechnique: 'DECISION_TABLE',
      expectedStatus: input.expectedStatus ?? 200,
      assertions: [
        {
          type: 'JSON_PATH_GTE',
          target,
          expected: Number.isFinite(minVal) ? minVal : 1,
          description: `[${reqCode}] ${target} >= ${minVal}`,
        },
      ],
    };
  }
  const target = input.targetPath || '$.status';
  return {
    id: shortId,
    description: input.description?.trim() || `Verify ${target} equals ${JSON.stringify(input.expectedValue)}`,
    category: 'POSITIVE',
    istqbTechnique: 'DECISION_TABLE',
    expectedStatus: input.expectedStatus ?? 200,
    assertions: [
      {
        type: 'JSON_PATH_EQUALS',
        target,
        expected: input.expectedValue,
        description: `[${reqCode}] ${target} == ${JSON.stringify(input.expectedValue)}`,
      },
    ],
  };
}

export function stripVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeAsciiText(input: string): string {
  return stripVietnameseDiacritics(input)
    .toLowerCase()
    .replace(/[^a-z0-9/{}_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemEnglishToken(word: string): string {
  const w = word.toLowerCase().trim();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('boxes')) return w.slice(0, -2);
  if (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

// General cross-domain Vietnamese -> English canonical software concept lexicon (not tied to any single app)
const VI_CONCEPT_PHRASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['san pham', ['product', 'item']],
  ['mat hang', ['product', 'item']],
  ['danh muc', ['catalog', 'category', 'product']],
  ['khach hang', ['customer', 'client', 'buyer']],
  ['nguoi mua', ['customer', 'buyer']],
  ['gio hang', ['cart', 'basket']],
  ['don hang', ['order']],
  ['dat hang', ['order', 'checkout']],
  ['thanh toan', ['payment', 'pay', 'checkout']],
  ['khuyen mai', ['coupon', 'promo', 'discount', 'voucher']],
  ['ma giam gia', ['coupon', 'discount', 'voucher']],
  ['giam gia', ['coupon', 'discount']],
  ['ton kho', ['inventory', 'stock']],
  ['kho hang', ['warehouse', 'inventory']],
  ['van chuyen', ['shipment', 'shipping', 'delivery']],
  ['giao hang', ['shipment', 'delivery']],
  ['kien hang', ['box', 'package', 'parcel']],
  ['dong hop', ['box', 'pack']],
  ['nguoi dung', ['user']],
  ['tai khoan', ['account', 'user', 'customer']],
  ['ho so', ['profile', 'account', 'customer']],
  ['dang nhap', ['login', 'auth', 'session']],
  ['dang xuat', ['logout']],
  ['mat khau', ['password']],
  ['phan quyen', ['role', 'permission']],
  ['thu cung', ['pet', 'animal']],
  ['vat nuoi', ['pet', 'animal']],
  ['tiem chung', ['vaccination', 'vaccine']],
  ['dat phong', ['booking', 'reservation', 'room']],
  ['dat cho', ['booking', 'reservation']],
  ['dat lich', ['appointment', 'booking', 'schedule']],
  ['hoa don', ['invoice', 'bill', 'receipt']],
  ['bao cao', ['report']],
  ['thue', ['tax']],
  ['nhan vien', ['employee', 'staff']],
  ['phong ban', ['department']],
  ['doc gia', ['reader', 'member']],
  ['muon sach', ['loan', 'borrow', 'book']],
  ['bai viet', ['article', 'post']],
  ['tin tuc', ['news', 'article']],
  ['binh luan', ['comment', 'review']],
  ['danh gia', ['review', 'rating']],
  ['hinh anh', ['image', 'photo', 'upload']],
  ['tai tep', ['upload', 'file']],
  ['tep tin', ['file', 'document']],
];

function extractCanonicalStems(rawText: string): Set<string> {
  const norm = normalizeAsciiText(rawText);
  const stems = new Set<string>();
  for (const [viPhrase, enMapped] of VI_CONCEPT_PHRASES) {
    if (norm.includes(viPhrase)) {
      for (const en of enMapped) stems.add(stemEnglishToken(en));
    }
  }
  const stopWords = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'then', 'given',
    'shall', 'must', 'should', 'will', 'allow', 'able', 'system', 'user', 'users', 'api',
    'http', 'json', 'return', 'returns', 'returned', 'status', 'code', 'error', 'valid',
    'khach', 'hang', 'muon', 'phai', 'duoc', 'phep', 'khong', 'trong', 'theo', 'danh',
    'sach', 'cua', 'cho', 'khi', 'thi', 'neu', 'tra', 'loi', 'moi', 'can', 'biet', 'thong',
  ]);
  for (const tok of norm.split(/[^a-z0-9]+/)) {
    if (tok.length >= 3 && !stopWords.has(tok) && !/^\d+$/.test(tok)) {
      stems.add(stemEnglishToken(tok));
    }
  }
  return stems;
}

function normalizePathStructure(rawPath: string): string {
  return (
    '/' +
    rawPath
      .split('?')[0]
      .trim()
      .split('/')
      .filter(Boolean)
      .map((seg) => (/^\{[^}]+\}$/.test(seg) || /^:[a-zA-Z0-9_]+$/.test(seg) ? '{param}' : seg.toLowerCase()))
      .join('/')
  );
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function extractInlineEndpointAndStatuses(text: string): {
  method?: HttpMethod;
  pathPattern?: string;
  statuses?: number[];
} {
  const epMatch = text.match(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[a-zA-Z0-9/_{}:.-]+)/i);
  const statusMatches = Array.from(text.matchAll(/\b(200|201|202|204|400|401|403|404|409|422)\b/g)).map((m) =>
    Number(m[1]),
  );
  return {
    method: epMatch ? (epMatch[1].toUpperCase() as HttpMethod) : undefined,
    pathPattern: epMatch ? epMatch[2] : undefined,
    statuses: statusMatches.length > 0 ? Array.from(new Set(statusMatches)) : undefined,
  };
}

function detectTableColumnRoles(headers: string[]): {
  codeCol: number;
  moduleCol: number;
  endpointCol: number;
  titleCol: number;
  ruleCol: number;
  priorityCol: number;
} {
  const norm = headers.map((h) => normalizeAsciiText(h));
  const findCol = (re: RegExp, exclude: number[] = []) =>
    norm.findIndex((h, idx) => !exclude.includes(idx) && re.test(h));

  const codeCol = findCol(/\b(req|code|ma|id)\b/);
  const endpointCol = findCol(/\b(endpoint|api|path|route|url)\b/, [codeCol]);
  const moduleCol = findCol(/\b(module|phan he|nhom|epic|domain|feature)\b/, [codeCol, endpointCol]);
  const priorityCol = findCol(/\b(priority|uu tien|muc do)\b/, [codeCol, endpointCol, moduleCol]);
  const titleCol = findCol(
    /\b(title|ten|chuc nang|summary|story|hang muc)\b/,
    [codeCol, endpointCol, moduleCol, priorityCol],
  );
  const ruleCol = findCol(
    /\b(rule|quy tac|mo ta|description|requirement|yeu cau|chi tiet|acceptance|dieu kien)\b/,
    [codeCol, endpointCol, moduleCol, priorityCol, titleCol],
  );
  return { codeCol, moduleCol, endpointCol, titleCol, ruleCol, priorityCol };
}

function buildRequirementFromTableRow(
  cells: string[],
  roles: ReturnType<typeof detectTableColumnRoles>,
  seq: number,
): SrsRequirement | null {
  if (cells.every((c) => !c.trim())) return null;
  const rawCode = roles.codeCol >= 0 ? cells[roles.codeCol]?.trim() : '';
  const inlineCode = cells[0]?.match(/^(REQ-[A-Z0-9_-]+)$/i)?.[1];
  const code = (rawCode || inlineCode || `REQ-${String(seq).padStart(3, '0')}`).toUpperCase();

  const moduleName = (roles.moduleCol >= 0 ? cells[roles.moduleCol]?.trim() : '') || 'General';
  const epSource =
    (roles.endpointCol >= 0 ? cells[roles.endpointCol]?.trim() : '') ||
    cells.find((c) => /^(GET|POST|PUT|PATCH|DELETE)\s+\/\S+/i.test(c.trim())) ||
    '';
  const ruleText =
    (roles.ruleCol >= 0 ? cells[roles.ruleCol]?.trim() : '') ||
    cells[cells.length - 1]?.trim() ||
    '';
  const rawTitle =
    (roles.titleCol >= 0 ? cells[roles.titleCol]?.trim() : '') ||
    (ruleText ? (ruleText.length > 88 ? `${ruleText.slice(0, 85)}...` : ruleText) : code);

  if (!rawTitle || /^[-:]+$/.test(rawTitle)) return null;

  const inline = extractInlineEndpointAndStatuses(`${epSource} ${ruleText}`);
  const prioRaw = (roles.priorityCol >= 0 ? cells[roles.priorityCol]?.trim() : '').toUpperCase();
  const priority = prioRaw === 'HIGH' || prioRaw === 'LOW' ? prioRaw : 'MEDIUM';

  return {
    id: `req_${crypto.randomUUID().slice(0, 8)}`,
    code,
    title: rawTitle,
    module: moduleName,
    description: ruleText || rawTitle,
    expectedMethod: inline.method,
    expectedPathPattern: inline.pathPattern,
    expectedStatuses: inline.statuses,
    businessRules: ruleText ? [ruleText] : [rawTitle],
    priority,
    extractionSource: 'STRUCTURED',
  };
}

export function parseSrsDocumentDeterministic(rawText: string): SrsRequirement[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. Structured JSON
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as SrsRequirement[] | { requirements?: SrsRequirement[] };
      const arr = Array.isArray(parsed) ? parsed : parsed.requirements ?? [];
      if (arr.length > 0) {
        return arr.map((item, idx) => ({
          id: item.id || `req_${idx + 1}`,
          code: item.code || `REQ-${String(idx + 1).padStart(3, '0')}`,
          title: item.title || `Requirement ${idx + 1}`,
          module: item.module || 'General',
          description: item.description || item.title || '',
          expectedMethod:
            item.expectedMethod && VALID_METHODS.has(item.expectedMethod) ? item.expectedMethod : undefined,
          expectedPathPattern: item.expectedPathPattern,
          expectedStatuses: Array.isArray(item.expectedStatuses) ? item.expectedStatuses : undefined,
          businessRules: Array.isArray(item.businessRules) ? item.businessRules : [],
          ruleChecks: Array.isArray(item.ruleChecks) ? item.ruleChecks : undefined,
          priority: item.priority === 'HIGH' || item.priority === 'LOW' ? item.priority : 'MEDIUM',
          extractionSource: 'STRUCTURED',
        }));
      }
    } catch {
      // Fall through to Markdown / CSV / Freeform parser
    }
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');

  // 2. CSV Sheet Detection (first non-empty line has comma-separated requirement headers)
  const nonEmptyLines = lines.map((l) => l.trim()).filter(Boolean);
  if (
    nonEmptyLines.length >= 2 &&
    !nonEmptyLines[0].startsWith('#') &&
    !nonEmptyLines[0].startsWith('|') &&
    nonEmptyLines[0].includes(',')
  ) {
    const headerCells = parseCsvLine(nonEmptyLines[0]);
    const roles = detectTableColumnRoles(headerCells);
    if (headerCells.length >= 2 && (roles.codeCol >= 0 || roles.ruleCol >= 0 || roles.titleCol >= 0)) {
      const csvReqs: SrsRequirement[] = [];
      for (let i = 1; i < nonEmptyLines.length; i += 1) {
        const rowCells = parseCsvLine(nonEmptyLines[i]);
        const built = buildRequirementFromTableRow(rowCells, roles, csvReqs.length + 1);
        if (built) csvReqs.push(built);
      }
      if (csvReqs.length > 0) return csvReqs;
    }
  }

  // 3. Structured Markdown Headings (### REQ-XXX: ...) & Header-Aware Pipe Tables
  const structuredReqs: SrsRequirement[] = [];
  let current: SrsRequirement | null = null;
  let tableHeaders: string[] | null = null;
  let tableRoles: ReturnType<typeof detectTableColumnRoles> | null = null;

  const flushCurrent = () => {
    if (!current) return;
    if (!current.description) {
      current.description = current.businessRules[0] || current.title;
    }
    structuredReqs.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      tableHeaders = null;
      tableRoles = null;
      continue;
    }

    const headingMatch = line.match(/^#{2,4}\s+(REQ-[A-Z0-9_-]+)\s*[:\-–—]\s*(.+)$/i);
    if (headingMatch) {
      flushCurrent();
      current = {
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: headingMatch[1].toUpperCase(),
        title: headingMatch[2].trim(),
        module: 'General',
        description: '',
        businessRules: [],
        priority: 'MEDIUM',
        extractionSource: 'STRUCTURED',
      };
      continue;
    }

    if (line.startsWith('|') && line.endsWith('|') && !current) {
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      const isSep = cells.every((c) => /^:?-{2,}:?$/.test(c));
      if (isSep) continue;

      const nextLine = (lines[i + 1] || '').trim();
      const nextIsSep =
        nextLine.startsWith('|') &&
        nextLine.endsWith('|') &&
        nextLine
          .slice(1, -1)
          .split('|')
          .every((c) => /^:?-{2,}:?$/.test(c.trim()));

      if (!tableHeaders && nextIsSep) {
        tableHeaders = cells;
        tableRoles = detectTableColumnRoles(cells);
        continue;
      }

      if (tableRoles || /^REQ-[A-Z0-9_-]+$/i.test(cells[0] || '')) {
        const effectiveRoles =
          tableRoles ??
          ({
            codeCol: 0,
            moduleCol: cells.length >= 4 ? 1 : -1,
            endpointCol: cells.findIndex((c) => /^(GET|POST|PUT|PATCH|DELETE)\s+\/\S+/i.test(c)),
            titleCol: -1,
            ruleCol: cells.length - 1,
            priorityCol: -1,
          });
        const built = buildRequirementFromTableRow(cells, effectiveRoles, structuredReqs.length + 1);
        if (built) structuredReqs.push(built);
        continue;
      }
    }

    if (!current) continue;

    const kvMatch = line.match(/^[-*]\s*\*\*([^*]+?):\*\*\s*(.+)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim().toLowerCase();
      const val = kvMatch[2].trim();
      if (key === 'module') {
        current.module = val;
      } else if (key === 'priority') {
        const up = val.toUpperCase();
        if (up === 'HIGH' || up === 'MEDIUM' || up === 'LOW') current.priority = up;
      } else if (key === 'endpoint') {
        const ep = val.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/i);
        if (ep) {
          current.expectedMethod = ep[1].toUpperCase() as HttpMethod;
          current.expectedPathPattern = ep[2];
        }
      } else if (key === 'statuses') {
        const codes = val
          .split(/[,\s]+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n >= 100 && n <= 599);
        if (codes.length > 0) current.expectedStatuses = codes;
      } else if (key === 'rule' || key === 'business rule') {
        current.businessRules.push(val);
        if (!current.description) current.description = val;
      } else if (key === 'checkjson') {
        try {
          const check = JSON.parse(val) as SrsRuleCheckSpec;
          if (check && check.id && check.expectedStatus) {
            current.ruleChecks = [...(current.ruleChecks ?? []), check];
          }
        } catch {
          // Ignore malformed CheckJSON metadata
        }
      }
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      current.businessRules.push(bulletMatch[1].trim());
    } else if (!line.startsWith('#') && !line.startsWith('---')) {
      current.description = current.description ? `${current.description} ${line}` : line;
    }
  }
  flushCurrent();
  if (structuredReqs.length > 0) return structuredReqs;

  // 4. Freeform Rule-Based Parser (Numbered/Bulleted rules, EN "shall/must", VI "phải/cần/Là...tôi muốn", Gherkin)
  return parseFreeformRequirementsDeterministic(lines);
}

function parseFreeformRequirementsDeterministic(lines: string[]): SrsRequirement[] {
  const results: SrsRequirement[] = [];
  let activeModule = 'General';
  let gherkinBuffer: string[] = [];

  const pushFreeform = (rawText: string) => {
    const cleaned = rawText.replace(/\s+/g, ' ').trim();
    if (cleaned.length < 15) return;
    const explicitReq = cleaned.match(/^(REQ-[A-Z0-9_-]+)\s*[:\-–—.]\s*(.+)$/i);
    const bodyText = explicitReq ? explicitReq[2].trim() : cleaned;
    const code = explicitReq
      ? explicitReq[1].toUpperCase()
      : `REQ-${String(results.length + 1).padStart(3, '0')}`;
    const inline = extractInlineEndpointAndStatuses(bodyText);
    const norm = normalizeAsciiText(bodyText);
    const isHigh = /\b(must|shall|phai|409|401|403|payment|order|thanh toan|don hang|encrypt|ma hoa)\b/.test(norm);

    results.push({
      id: `req_${crypto.randomUUID().slice(0, 8)}`,
      code,
      title: bodyText.length > 92 ? `${bodyText.slice(0, 89)}...` : bodyText,
      module: activeModule,
      description: bodyText,
      expectedMethod: inline.method,
      expectedPathPattern: inline.pathPattern,
      expectedStatuses: inline.statuses,
      businessRules: [bodyText],
      priority: isHigh ? 'HIGH' : 'MEDIUM',
      extractionSource: 'FREEFORM_RULE',
    });
  };

  const flushGherkin = () => {
    if (gherkinBuffer.length > 0) {
      pushFreeform(gherkinBuffer.join(' — '));
      gherkinBuffer = [];
    }
  };

  const normativePattern =
    /\b(shall|must|should|allow|reject|return|as an?|i want|phai|can|cho phep|duoc phep|khong duoc|tra ve|tu choi|toi muon)\b/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^---+$/.test(line)) {
      flushGherkin();
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushGherkin();
      const hText = heading[2].trim();
      const hNorm = normalizeAsciiText(hText);
      if (
        heading[1].length >= 2 &&
        !/\b(srs|software requirements|tai lieu|dac ta|scope|overview|functional requirements)\b/.test(hNorm)
      ) {
        activeModule = hText;
      }
      continue;
    }

    // Gherkin lines (EN & VI)
    if (/^(Scenario|Kịch bản|Kich ban|Given|Cho|When|Khi|Then|Thì|Thi|And|Và|Va)\b[:\s]/i.test(stripVietnameseDiacritics(line))) {
      if (/^(Scenario|Kich ban)\b/i.test(stripVietnameseDiacritics(line))) flushGherkin();
      gherkinBuffer.push(line);
      continue;
    }
    flushGherkin();

    // Numbered or bulleted requirement line
    const listMatch = line.match(/^(?:\d+[.)]|[-*•])\s+(.+)$/);
    if (listMatch) {
      pushFreeform(listMatch[1]);
      continue;
    }

    // Standalone normative sentence / User story paragraph
    if (normativePattern.test(normalizeAsciiText(line))) {
      pushFreeform(line);
    }
  }
  flushGherkin();
  return results;
}

export async function extractSrsRequirements(
  rawText: string,
  spec?: SpecRecord,
  aiOptions: Parameters<typeof runZeroCostAiStructuredJson>[2] = {},
): Promise<{ requirements: SrsRequirement[]; usedAi: boolean }> {
  const deterministic = parseSrsDocumentDeterministic(rawText);
  if (deterministic.length > 0) {
    return { requirements: deterministic, usedAi: false };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { requirements: [], usedAi: false };
  }

  try {
    const knownOps = (spec?.operations ?? []).map((o) => ({
      operationId: o.operationId,
      method: o.method,
      path: o.path,
      summary: o.summary,
    }));
    const skillPrompt = buildSkillBoundedPrompt('qa-srs-mapper', {
      srsText: trimmed.slice(0, 14000),
      knownOpenApiOperations: knownOps,
    });
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify([skillPrompt.skillHash, trimmed, knownOps]))
      .digest('hex')
      .slice(0, 16);

    const aiRes = await runZeroCostAiStructuredJson(
      skillPrompt.prompt,
      {
        type: 'array',
        items: {
          type: 'object',
          required: ['code', 'title', 'module', 'description', 'businessRules', 'priority'],
          properties: {
            code: { type: 'string' },
            title: { type: 'string' },
            module: { type: 'string' },
            description: { type: 'string' },
            expectedMethod: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
            expectedPathPattern: { type: 'string' },
            expectedStatuses: { type: 'array', items: { type: 'integer' } },
            suggestedOperationIds: { type: 'array', items: { type: 'string' } },
            businessRules: { type: 'array', items: { type: 'string' } },
            priority: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
          },
        },
      },
      {
        ...aiOptions,
        cacheKey: `srs_map:${skillPrompt.skillHash}:${hash}`,
        operationHash: hash,
        validateResponse: (items) => {
          if (!items.length) throw new Error('Empty SRS extraction response');
        },
      },
    );

    const parsed = JSON.parse(aiRes.text) as Array<Omit<SrsRequirement, 'id'>>;
    return {
      requirements: parsed.map((r, i) => ({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: r.code || `REQ-${String(i + 1).padStart(3, '0')}`,
        title: r.title || `Requirement ${i + 1}`,
        module: r.module || 'General',
        description: r.description || r.title || '',
        expectedMethod: r.expectedMethod && VALID_METHODS.has(r.expectedMethod) ? r.expectedMethod : undefined,
        expectedPathPattern: r.expectedPathPattern,
        expectedStatuses: r.expectedStatuses,
        suggestedOperationIds: Array.isArray(r.suggestedOperationIds) ? r.suggestedOperationIds : undefined,
        businessRules: Array.isArray(r.businessRules) ? r.businessRules : [],
        priority: r.priority === 'HIGH' || r.priority === 'LOW' ? r.priority : 'MEDIUM',
        extractionSource: 'AI_ASSISTED',
      })),
      usedAi: true,
    };
  } catch {
    const fallbackParagraphs = trimmed
      .split(/\n{2,}/)
      .map((p) => p.replace(/^#+\s*/, '').trim())
      .filter((p) => p.length > 12);
    return {
      requirements: fallbackParagraphs.map((p, idx) => ({
        id: `req_${crypto.randomUUID().slice(0, 8)}`,
        code: `REQ-${String(idx + 1).padStart(3, '0')}`,
        title: p.slice(0, 72),
        module: 'General',
        description: p,
        businessRules: [p],
        priority: 'MEDIUM',
        extractionSource: 'FREEFORM_RULE',
      })),
      usedAi: false,
    };
  }
}

interface OperationMatchResult {
  matchedOps: ParsedOperation[];
  confidence: RtmConfidence;
  needsReview: boolean;
  manualOverride: boolean;
}

function inferActionProfile(text: string): {
  methods: HttpMethod[];
  wantsCancel: boolean;
  wantsCollection: boolean;
  wantsSingleById: boolean;
  ambiguousVerb: boolean;
} {
  const norm = ` ${normalizeAsciiText(text)} `;
  const wantsCancel = /\b(cancel|abort|void|huy)\b/.test(norm);
  const wantsCollection = /\b(list|all|filter|search|find|query|danh sach|tim|loc)\b/.test(norm);
  const wantsSingleById = /\b(by id|by uuid|detail|details|profile|snapshot|chi tiet|ho so|theo id|theo uuid)\b/.test(
    norm,
  );
  const ambiguousVerb =
    /\b(manage|handle|maintain|administer|quan ly|xu ly)\b/.test(norm) &&
    !/\b(create|add|update|delete|get|list|tao|them|sua|xoa|xem)\b/.test(norm);

  const methods: HttpMethod[] = [];
  if (wantsCancel) methods.push('POST', 'DELETE');
  if (/\b(create|add|register|provision|initialize|init|place|checkout|submit|apply|tao|them|dang ky|khoi tao|dat don|dat hang|ap ma)\b/.test(norm)) {
    methods.push('POST');
  }
  if (/\b(update|edit|modify|set|change|patch|cap nhat|sua|chinh sua|thiet lap|thay doi)\b/.test(norm)) {
    methods.push('PUT', 'PATCH');
  }
  if (/\b(delete|remove|xoa|go bo)\b/.test(norm)) {
    methods.push('DELETE');
  }
  if (/\b(list|view|get|fetch|retrieve|lookup|search|filter|find|read|xem|lay|tra cuu|tim|loc|danh sach|hien thi)\b/.test(norm)) {
    methods.push('GET');
  }
  return {
    methods: Array.from(new Set(methods)),
    wantsCancel,
    wantsCollection,
    wantsSingleById,
    ambiguousVerb,
  };
}

function getOperationStems(op: ParsedOperation): {
  resourceStems: Set<string>;
  fieldStems: Set<string>;
} {
  const resourceStems = new Set<string>();
  const pathSegs = op.path
    .split('/')
    .filter((s) => s && !s.startsWith('{') && !/^api$/i.test(s) && !/^v\d+$/i.test(s));
  for (const seg of pathSegs) {
    for (const part of seg.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^a-zA-Z0-9]+/)) {
      if (part.length >= 3) resourceStems.add(stemEnglishToken(part));
    }
  }
  const camelParts = `${op.operationId} ${op.tags.join(' ')}`
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  const genericVerbs = new Set(['get', 'list', 'find', 'create', 'add', 'post', 'put', 'update', 'set', 'delete', 'remove']);
  for (const p of camelParts) {
    if (p.length >= 3 && !genericVerbs.has(p)) resourceStems.add(stemEnglishToken(p));
  }

  const fieldStems = new Set<string>();
  for (const f of [...op.pathParams, ...op.queryParams, ...op.bodyFields]) {
    for (const p of f.name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)) {
      if (p.length >= 3) fieldStems.add(stemEnglishToken(p));
    }
  }
  for (const tok of normalizeAsciiText(`${op.summary} ${op.description}`).split(' ')) {
    if (tok.length >= 3 && !genericVerbs.has(tok)) fieldStems.add(stemEnglishToken(tok));
  }
  return { resourceStems, fieldStems };
}

function scoreRequirementAgainstOperations(
  req: SrsRequirement,
  operations: ParsedOperation[],
): OperationMatchResult {
  // 1. Human manual overrides
  if (req.manualStatus === 'NOT_APPLICABLE' || req.manualStatus === 'MISSING_API') {
    return { matchedOps: [], confidence: 'HIGH', needsReview: false, manualOverride: true };
  }
  if (Array.isArray(req.manualOperationIds) && req.manualOperationIds.length > 0) {
    const manualSet = new Set(req.manualOperationIds);
    const chosen = operations.filter((o) => manualSet.has(o.operationId));
    return { matchedOps: chosen, confidence: 'HIGH', needsReview: false, manualOverride: true };
  }

  // 2. Explicit method + path declared in SRS
  if (req.expectedPathPattern) {
    const expectedNorm = normalizePathStructure(req.expectedPathPattern);
    const exactMatches = operations.filter((op) => {
      const pathSame = normalizePathStructure(op.path) === expectedNorm;
      const methodSame = !req.expectedMethod || op.method === req.expectedMethod;
      return pathSame && methodSame;
    });
    return {
      matchedOps: exactMatches,
      confidence: 'HIGH',
      needsReview: false,
      manualOverride: false,
    };
  }

  // 3. AI-suggested operationIds require human confirmation (NEEDS_REVIEW)
  if (req.extractionSource === 'AI_ASSISTED' && req.suggestedOperationIds?.length) {
    const suggestedSet = new Set(req.suggestedOperationIds);
    const aiMatches = operations.filter((o) => suggestedSet.has(o.operationId));
    if (aiMatches.length > 0) {
      return {
        matchedOps: aiMatches,
        confidence: 'LOW',
        needsReview: true,
        manualOverride: false,
      };
    }
  }

  // 4. Rule-based bilingual AST scoring
  const fullText = `${req.title} ${req.description} ${req.businessRules.join(' ')}`;
  const reqStems = extractCanonicalStems(fullText);
  if (reqStems.size === 0) {
    return { matchedOps: [], confidence: 'HIGH', needsReview: false, manualOverride: false };
  }

  const action = inferActionProfile(fullText);
  const effectiveMethods = req.expectedMethod ? [req.expectedMethod] : action.methods;

  const scored = operations
    .map((op) => {
      const { resourceStems, fieldStems } = getOperationStems(op);
      let resourceHits = 0;
      for (const s of resourceStems) {
        if (s !== 'cancel' && reqStems.has(s)) resourceHits += 1;
      }
      if (resourceHits === 0) return { op, score: 0 };

      let score = resourceHits * 4;
      const opIsCancel = /cancel/i.test(`${op.operationId} ${op.path}`);
      const endsWithParam = /\{[^}]+\}$/.test(op.path);

      if (action.wantsCancel) {
        score += opIsCancel ? 6 : -3;
      } else if (opIsCancel) {
        score -= 3;
      }

      if (effectiveMethods.length > 0) {
        score += effectiveMethods.includes(op.method) ? 3 : -2;
      }

      if (op.method === 'GET') {
        if (action.wantsCollection && !endsWithParam) score += 2.5;
        if (action.wantsSingleById && endsWithParam) score += 2.5;
      } else if (op.method === 'POST' && !endsWithParam && !opIsCancel) {
        score += 1;
      }

      let fieldHits = 0;
      for (const fs of fieldStems) {
        if (!resourceStems.has(fs) && reqStems.has(fs)) fieldHits += 1;
      }
      score += Math.min(3, fieldHits * 1.5);

      for (const st of req.expectedStatuses ?? []) {
        if (op.responseStatuses.includes(String(st))) score += 1;
      }

      return { op, score };
    })
    .filter((item) => item.score >= 4)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { matchedOps: [], confidence: 'HIGH', needsReview: false, manualOverride: false };
  }

  const top1 = scored[0];
  const top2 = scored[1];
  const isTiedOrAmbiguous =
    action.ambiguousVerb ||
    top1.score < 6.5 ||
    (top2 !== undefined && top1.score - top2.score <= 1.2);

  if (isTiedOrAmbiguous) {
    const candidates = top2 && top1.score - top2.score <= 1.2 ? [top1.op, top2.op] : [top1.op];
    return {
      matchedOps: candidates,
      confidence: 'LOW',
      needsReview: true,
      manualOverride: false,
    };
  }

  return {
    matchedOps: [top1.op],
    confidence: top1.score >= 9 ? 'HIGH' : 'MEDIUM',
    needsReview: false,
    manualOverride: false,
  };
}

function matchRequirementToOperations(req: SrsRequirement, operations: ParsedOperation[]): ParsedOperation[] {
  const res = scoreRequirementAgainstOperations(req, operations);
  return res.needsReview ? [] : res.matchedOps;
}

function isRuleCheckSatisfied(check: SrsRuleCheckSpec, reqCode: string, opTests: TestCase[]): boolean {
  return opTests.some((tc) => {
    if (tc.enabled === false) return false;
    if (
      tc.requirementIds?.includes(reqCode) &&
      (tc.istqbRuleId?.includes(check.id) || tc.title.includes(check.id))
    ) {
      return true;
    }
    if (check.postSetupOperationId) {
      const hasPostStep = tc.setupSteps.some((s) => s.operationId === check.postSetupOperationId);
      const expectsStatus = tc.assertions.some(
        (a) =>
          (a.type === 'STATUS_CODE' && a.expected === check.expectedStatus) ||
          (a.type === 'STATUS_IN' && Array.isArray(a.expected) && a.expected.includes(check.expectedStatus)),
      );
      if (!hasPostStep || !expectsStatus) return false;
    }
    if (check.assertions && check.assertions.length > 0) {
      return check.assertions.every((reqAsrt) =>
        tc.assertions.some(
          (a) => a.type === reqAsrt.type && (!reqAsrt.target || a.target === reqAsrt.target),
        ),
      );
    }
    return Boolean(check.postSetupOperationId);
  });
}

export function buildSrsToSwaggerRtm(
  srs: SrsDocumentRecord,
  spec: SpecRecord,
  existingTests: TestCase[],
): SrsCoverageReport {
  const rows: RtmMappingRow[] = [];
  const mappedOpIds = new Set<string>();
  let coveredCount = 0;
  let ruleGapCount = 0;
  let needsReviewCount = 0;
  let missingApiCount = 0;
  let notApplicableCount = 0;

  for (const req of srs.requirements) {
    if (req.manualStatus === 'NOT_APPLICABLE') {
      notApplicableCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: [],
        endpoints: [],
        status: 'NOT_APPLICABLE',
        confidence: 'HIGH',
        manualOverride: true,
        matchedRules: ['Marked as Non-API / Non-Functional Requirement (excluded from API denominator).'],
        missingRules: [],
        suggestedAction: 'No REST API test required.',
        linkedTestStableIds: [],
      });
      continue;
    }

    const matchInfo = scoreRequirementAgainstOperations(req, spec.operations);

    if (matchInfo.needsReview) {
      needsReviewCount += 1;
      for (const op of matchInfo.matchedOps) mappedOpIds.add(op.operationId);
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: matchInfo.matchedOps.map((o) => o.operationId),
        endpoints: matchInfo.matchedOps.map((o) => `${o.method} ${o.path}`),
        status: 'NEEDS_REVIEW',
        confidence: matchInfo.confidence,
        manualOverride: false,
        matchedRules: [],
        missingRules: [
          `Ambiguous or AI-suggested mapping (${matchInfo.matchedOps.map((o) => o.operationId).join(' vs ')}) — human confirmation required before approval.`,
        ],
        suggestedAction: 'Select the exact Swagger endpoint (or mark Missing API / N/A) in the row dropdown.',
        linkedTestStableIds: [],
      });
      continue;
    }

    const matchedOps = matchInfo.matchedOps;
    if (matchedOps.length === 0) {
      missingApiCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: [],
        endpoints: req.expectedPathPattern
          ? [`${req.expectedMethod ?? 'ANY'} ${req.expectedPathPattern} (Missing in Swagger)`]
          : [],
        status: 'MISSING_API',
        confidence: matchInfo.confidence,
        manualOverride: matchInfo.manualOverride,
        matchedRules: [],
        missingRules: req.businessRules.length > 0 ? req.businessRules : [req.description],
        suggestedAction: `Backend gap: implement ${req.expectedMethod ?? ''} ${req.expectedPathPattern ?? req.title} in OpenAPI/Swagger, or select an existing endpoint if named differently.`,
        linkedTestStableIds: [],
      });
      continue;
    }

    for (const op of matchedOps) mappedOpIds.add(op.operationId);
    const opTests = existingTests.filter(
      (t) => t.enabled !== false && matchedOps.some((o) => o.operationId === t.operationId),
    );
    const matchedRules: string[] = [];
    const missingRules: string[] = [];

    for (const code of req.expectedStatuses ?? []) {
      if (code === 409 && !matchedOps.some((o) => o.responseStatuses.includes('409'))) {
        missingRules.push(`Swagger omits declared HTTP 409 Conflict required by ${req.code}.`);
      }
    }

    for (const check of req.ruleChecks ?? []) {
      if (isRuleCheckSatisfied(check, req.code, opTests)) {
        matchedRules.push(check.description);
      } else {
        missingRules.push(check.description);
      }
    }

    if (opTests.length === 0 && missingRules.length === 0) {
      missingRules.push('No enabled test cases currently cover this mapped endpoint.');
    } else if (missingRules.length === 0 && matchedRules.length === 0) {
      matchedRules.push(...(req.businessRules.length > 0 ? req.businessRules : [req.description]));
    }

    const linkedTestStableIds = opTests
      .filter((t) => {
        if (!req.ruleChecks || req.ruleChecks.length === 0) return true;
        return t.requirementIds?.includes(req.code) ?? false;
      })
      .map((t) => t.stableId);

    if (missingRules.length > 0) {
      ruleGapCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: matchedOps.map((o) => o.operationId),
        endpoints: matchedOps.map((o) => `${o.method} ${o.path}`),
        status: 'RULE_GAP',
        confidence: matchInfo.confidence,
        manualOverride: matchInfo.manualOverride,
        matchedRules,
        missingRules,
        suggestedAction: 'Click "Generate Gap Tests" to synthesize executable business-rule tests from SRS.',
        linkedTestStableIds,
      });
    } else {
      coveredCount += 1;
      rows.push({
        requirementId: req.id,
        requirementCode: req.code,
        requirementTitle: req.title,
        module: req.module,
        operationIds: matchedOps.map((o) => o.operationId),
        endpoints: matchedOps.map((o) => `${o.method} ${o.path}`),
        status: 'COVERED',
        confidence: matchInfo.confidence,
        manualOverride: matchInfo.manualOverride,
        matchedRules,
        missingRules: [],
        suggestedAction: 'Requirement covered by Swagger contract & test suite.',
        linkedTestStableIds,
      });
    }
  }

  let unmappedApiCount = 0;
  for (const op of spec.operations) {
    if (!mappedOpIds.has(op.operationId)) {
      unmappedApiCount += 1;
      const opTests = existingTests
        .filter((t) => t.operationId === op.operationId && t.enabled !== false)
        .map((t) => t.stableId);
      rows.push({
        module: op.tags[0] || 'Technical / Unmapped',
        operationIds: [op.operationId],
        endpoints: [`${op.method} ${op.path}`],
        status: 'UNMAPPED_API',
        matchedRules: [],
        missingRules: ['Endpoint exists in Swagger but is not referenced in the SRS document.'],
        suggestedAction: 'Confirm whether this is a technical/internal endpoint (e.g. /health) or an undocumented feature.',
        linkedTestStableIds: opTests,
      });
    }
  }

  const totalRequirements = srs.requirements.length;
  const applicableRequirements = Math.max(0, totalRequirements - notApplicableCount);
  const presentEndpoints = coveredCount + ruleGapCount;
  return {
    srsId: srs.id,
    specId: spec.id,
    mappingStatus: srs.mappingStatus,
    totalRequirements,
    applicableRequirements,
    coveredCount,
    ruleGapCount,
    needsReviewCount,
    missingApiCount,
    notApplicableCount,
    unmappedApiCount,
    endpointPresencePct:
      applicableRequirements > 0 ? Math.round((presentEndpoints / applicableRequirements) * 1000) / 10 : 100,
    requirementCoveragePct:
      applicableRequirements > 0 ? Math.round((coveredCount / applicableRequirements) * 1000) / 10 : 100,
    rows,
    generatedAt: new Date().toISOString(),
  };
}

function buildPostSetupStep(op: ParsedOperation): ExecutionStep {
  const extractions: VariableExtraction[] = [];
  for (const code of ['201', '200']) {
    const props = (op.responseSchemas[code]?.properties ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(props)) {
      if (/id$/i.test(k)) {
        extractions.push({ variableName: k, jsonPath: `$.${k}` });
      }
    }
    if (extractions.length > 0) break;
  }
  const status = op.responseStatuses.includes('201') ? 201 : 200;
  return {
    id: `step_srs_${op.operationId}_${crypto.randomUUID().slice(0, 6)}`,
    label: `SRS State Transition: ${op.operationId}`,
    operationId: op.operationId,
    method: op.method,
    path: toTemplatedPath(op.path),
    headers: op.authHeader ? { [op.authHeader.headerName]: op.authHeader.valueTemplate } : undefined,
    body: buildValidBody(op),
    expectedStatus: status,
    extractions,
  };
}

export function tagTestCasesWithSrsRequirements(
  srs: SrsDocumentRecord,
  spec: SpecRecord,
  existingTests: TestCase[],
): TestCase[] {
  const now = new Date().toISOString();
  const reqCodesByOp = new Map<string, Set<string>>();
  for (const req of srs.requirements) {
    if (req.ruleChecks && req.ruleChecks.length > 0) continue;
    const matched = matchRequirementToOperations(req, spec.operations);
    for (const op of matched) {
      const set = reqCodesByOp.get(op.operationId) ?? new Set<string>();
      set.add(req.code);
      reqCodesByOp.set(op.operationId, set);
    }
  }
  return existingTests.map((tc) => {
    const extraCodes = reqCodesByOp.get(tc.operationId);
    if (!extraCodes || extraCodes.size === 0) return tc;
    const mergedIds = Array.from(new Set([...(tc.requirementIds ?? []), ...extraCodes]));
    return mergedIds.length === (tc.requirementIds?.length ?? 0)
      ? tc
      : { ...tc, requirementIds: mergedIds, updatedAt: now };
  });
}

export function synthesizeGapTestsFromRtm(
  spec: SpecRecord,
  recipes: PrerequisiteRecipe[],
  srs: SrsDocumentRecord,
  existingTests: TestCase[],
): { addedTests: TestCase[]; updatedExisting: TestCase[] } {
  const recipeMap = new Map(recipes.map((r) => [r.operationId, r]));
  const now = new Date().toISOString();

  const updatedExisting = tagTestCasesWithSrsRequirements(srs, spec, existingTests);
  const addedTests: TestCase[] = [];
  const allWorking = [...updatedExisting];

  for (const req of srs.requirements) {
    if (!req.ruleChecks || req.ruleChecks.length === 0) continue;
    const matchedOps = matchRequirementToOperations(req, spec.operations);
    if (matchedOps.length === 0) continue;
    const op = matchedOps[0];
    const recipe = recipeMap.get(op.operationId);
    const opTests = allWorking.filter((t) => t.operationId === op.operationId);

    for (const check of req.ruleChecks) {
      if (isRuleCheckSatisfied(check, req.code, opTests)) continue;

      const cat = check.category || 'POSITIVE';
      const prefix = `TC-${op.operationId}-${CAT_SHORT[cat]}-`;
      let maxSeq = 0;
      for (const t of allWorking) {
        if (t.stableId.startsWith(prefix)) {
          const seq = Number.parseInt(t.stableId.slice(prefix.length), 10);
          if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
        }
      }
      const stableId = `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;

      const baseSetup = recipe ? [...recipe.steps] : [];
      let useRecipeSetup = Boolean(recipe);
      if (check.postSetupOperationId) {
        const postOp = spec.operations.find((o) => o.operationId === check.postSetupOperationId);
        if (postOp) {
          const postRecipe = recipeMap.get(postOp.operationId);
          const combinedSteps =
            postRecipe && postRecipe.steps.length > baseSetup.length
              ? [...postRecipe.steps]
              : [...baseSetup];
          combinedSteps.push(buildPostSetupStep(postOp));
          baseSetup.splice(0, baseSetup.length, ...combinedSteps);
          useRecipeSetup = false;
        }
      }

      const assertions: TestAssertion[] = [
        {
          id: `asrt_srs_status_${crypto.randomUUID().slice(0, 6)}`,
          type: 'STATUS_CODE',
          expected: check.expectedStatus,
          description: `[${req.code}] Expected HTTP ${check.expectedStatus}`,
        },
        ...(check.assertions ?? []).map((a) => ({
          id: `asrt_srs_${crypto.randomUUID().slice(0, 6)}`,
          type: a.type,
          target: a.target,
          expected: a.expected,
          description: `[${req.code}] ${a.description}`,
        })),
      ];

      const validBody = buildValidBody(op);
      const body =
        check.requestBodyOverride && validBody && typeof validBody === 'object' && !Array.isArray(validBody)
          ? { ...(validBody as Record<string, unknown>), ...check.requestBodyOverride }
          : validBody;

      const partial = {
        operationId: op.operationId,
        recipeId: recipe?.id,
        useRecipeSetup,
        title: `[SRS ${req.code}] ${op.summary || op.operationId} — ${check.description}`,
        description: `${req.title}: ${check.description}`,
        category: cat,
        istqbTechnique: check.istqbTechnique,
        istqbRuleId: `ISTQB-SRS:${req.code}:${check.id}`,
        requirementIds: [req.code],
        setupSteps: baseSetup,
        request: {
          method: op.method,
          path: toTemplatedPath(op.path),
          headers: op.authHeader ? { [op.authHeader.headerName]: op.authHeader.valueTemplate } : undefined,
          body,
        },
        assertions,
        teardownSteps: check.expectedStatus < 300 && recipe ? recipe.teardownSteps : [],
        source: 'SCHEMA' as const,
      };

      const rawTc: TestCase = {
        ...partial,
        id: `tc_${crypto.randomUUID().slice(0, 10)}`,
        specId: spec.id,
        stableId,
        variant: 'V1_ORIGINAL',
        enabled: true,
        dependencyFootprint: buildDependencyFootprint(partial, spec),
        operationSchemaHash: computeOperationSchemaHash(op),
        lifecycleStatus: 'VALIDATED',
        createdAt: now,
        updatedAt: now,
      };

      const validated = validateTestCaseContract(rawTc, spec, recipe, {
        autoFix: true,
        attachSchemaAssertions: check.expectedStatus >= 200 && check.expectedStatus < 300,
      }).testCase;

      addedTests.push(validated);
      allWorking.push(validated);
    }
  }

  return { addedTests, updatedExisting };
}
