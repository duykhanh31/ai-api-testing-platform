import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_QA_SKILL_ROLES,
  buildSkillBoundedPrompt,
  listAllQaSkills,
  loadQaSkill,
} from '../src/services/skillLoader.ts';
import { parseOpenApiSpec } from '../src/services/openapiParser.ts';
import {
  computeIstqbObligationCoverage,
  generateHybridTestSuite,
  generateSchemaTestCases,
  refineRecipesWithAi,
  reviewTestSuiteWithSeniorSkill,
  synthesizePrerequisiteRecipes,
} from '../src/services/testGenerator.ts';

const ISTQB_SAMPLE_SPEC = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'ISTQB Orders Lab', version: '1.0.0' },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/api/v1/auth/login': {
      post: {
        operationId: 'loginUser',
        summary: 'Login user',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 6, maxLength: 32 },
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
                  required: ['token'],
                  properties: { token: { type: 'string' } },
                },
              },
            },
          },
          '422': { description: 'Validation error' },
        },
      },
    },
    '/api/v1/orders': {
      post: {
        operationId: 'placeOrder',
        summary: 'Place Order',
        parameters: [
          {
            name: 'priorityScore',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 5 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['note', 'channel', 'quantity'],
                properties: {
                  note: { type: 'string', minLength: 3, maxLength: 20 },
                  recipientName: { type: 'string', minLength: 2, maxLength: 30 },
                  channel: { type: 'string', enum: ['WEB', 'MOBILE'] },
                  quantity: { type: 'integer', minimum: 1, maximum: 10 },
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
                  required: ['orderId', 'totalAmount'],
                  properties: {
                    orderId: { type: 'string', format: 'uuid' },
                    totalAmount: { type: 'integer' },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '422': { description: 'Invalid payload' },
        },
      },
    },
  },
});

describe('ST-02: Role-Bounded QA SKILL.md Loader & ISTQB Rule Engine', () => {
  it('loads all 5 required QA skills with validated rule sections and deterministic SHA-256 hashes', () => {
    assert.equal(ALL_QA_SKILL_ROLES.length, 5);
    const all = listAllQaSkills();
    assert.equal(all.length, 5);

    for (const role of ALL_QA_SKILL_ROLES) {
      const skill = loadQaSkill(role);
      assert.equal(skill.role, role);
      assert.ok(skill.name.length > 3);
      assert.ok(skill.version.length >= 3);
      assert.equal(skill.sha256.length, 16);
      for (const section of [
        '## Role',
        '## Input Contract',
        '## Mandatory Rules',
        '## Hard Prohibitions',
        '## Strict Output Schema',
      ]) {
        assert.ok(
          skill.instructions.includes(section),
          `Expected ${role} SKILL.md to contain section "${section}"`,
        );
      }
    }
  });

  it('embeds skill instructions, extra rules, and task JSON payload into a bounded prompt', () => {
    const built = buildSkillBoundedPrompt(
      'qa-testcase-generator',
      { operations: [{ operationId: 'createOrder' }] },
      ['Preserve setupVariables double-brace syntax'],
    );
    assert.equal(built.role, 'qa-testcase-generator');
    assert.equal(built.skillHash.length, 16);
    assert.ok(built.prompt.includes('## Hard Prohibitions'));
    assert.ok(built.prompt.includes('Preserve setupVariables double-brace syntax'));
    assert.ok(built.prompt.includes('"createOrder"'));
  });

  it('tags every schema test with ISTQB technique, preserves baseline stableIds append-only, and reaches 100% ISTQB obligation coverage in extended mode', () => {
    const spec = parseOpenApiSpec(ISTQB_SAMPLE_SPEC, { baseUrlOverride: 'http://localhost:3001' });
    const recipes = synthesizePrerequisiteRecipes(spec);

    const standardTests = generateSchemaTestCases(spec, recipes);
    assert.ok(standardTests.length > 0);
    for (const tc of standardTests) {
      assert.ok(tc.istqbTechnique, `Expected istqbTechnique on ${tc.stableId}`);
      assert.ok(tc.istqbRuleId, `Expected istqbRuleId on ${tc.stableId}`);
      assert.equal(tc.validation?.valid, true, `Expected valid contract on ${tc.stableId}`);
    }

    const extendedTests = generateSchemaTestCases(spec, recipes, undefined, {
      includeExtendedIstqb: true,
    });
    assert.ok(extendedTests.length > standardTests.length);

    // Every standard stableId must map to the exact same title (append-only guarantee)
    const extByStable = new Map(extendedTests.map((t) => [t.stableId, t]));
    for (const baseTc of standardTests) {
      const matched = extByStable.get(baseTc.stableId);
      assert.ok(matched, `Missing baseline stableId ${baseTc.stableId} in extended mode`);
      assert.equal(matched.title, baseTc.title, `stableId ${baseTc.stableId} shifted to different test!`);
    }

    // Extended ISTQB rules must scope rule IDs by field/query name so multi-field obligations never collapse
    const ruleIds = new Set(extendedTests.map((t) => t.istqbRuleId));
    assert.ok(ruleIds.has('ISTQB-BVA-STR-VALID-MIN:note'));
    assert.ok(ruleIds.has('ISTQB-BVA-STR-VALID-MIN:recipientName'));
    assert.ok(ruleIds.has('ISTQB-BVA-STR-VALID-MAX:note'));
    assert.ok(ruleIds.has('ISTQB-EP-ENUM-INVALID:channel'));
    assert.ok(ruleIds.has('ISTQB-DT-AUTH-MISSING'));
    assert.ok(ruleIds.has('ISTQB-BVA-QRY-NUM-MIN:priorityScore'));
    assert.ok(ruleIds.has('ISTQB-BVA-QRY-NUM-MAX:priorityScore'));
    for (const tc of extendedTests) {
      assert.equal(tc.validation?.valid, true, `Extended test ${tc.stableId} (${tc.istqbRuleId}) failed Stage 2 validation: ${JSON.stringify(tc.validation?.issues)}`);
    }

    const partialCov = computeIstqbObligationCoverage(spec, standardTests, { includeExtendedIstqb: true });
    assert.ok(partialCov.overallCoveragePct < 100);
    const fullCov = computeIstqbObligationCoverage(spec, extendedTests, { includeExtendedIstqb: true });
    assert.equal(fullCov.overallCoveragePct, 100);
    // Deleting one field's extended BVA test must reduce obligation coverage below 100%
    const missingSecondField = extendedTests.filter((t) => t.istqbRuleId !== 'ISTQB-BVA-STR-VALID-MIN:recipientName');
    const droppedCov = computeIstqbObligationCoverage(spec, missingSecondField, { includeExtendedIstqb: true });
    assert.ok(droppedCov.overallCoveragePct < 100, 'Multi-field extended obligations must not collapse into one rule ID');
  });

  it('routes AI test generation, recipe refinement, and QA senior review through their respective SKILL.md definitions', async () => {
    const spec = parseOpenApiSpec(ISTQB_SAMPLE_SPEC, { baseUrlOverride: 'http://localhost:3001' });
    // Add a 409 hint so refineRecipesWithAi exercises the AI skill path
    spec.operations[1].hasConflict409 = true;
    const recipes = synthesizePrerequisiteRecipes(spec);

    const seenCacheKeys: string[] = [];
    const refined = await refineRecipesWithAi(spec, recipes, {
      apiKeys: ['offline-key'],
      cacheLookup: (k) => {
        seenCacheKeys.push(k);
        return {
          responseJson: JSON.stringify([{ operationId: 'placeOrder', missingSetupOpIds: [] }]),
          modelUsed: 'gemini-3.5-flash-lite',
        };
      },
    });
    assert.equal(refined.usedAi, true);
    assert.ok(seenCacheKeys[0]?.includes(loadQaSkill('qa-test-data-engineer').sha256));

    const hybrid = await generateHybridTestSuite(spec, recipes, {
      apiKeys: ['offline-key'],
      operationIds: ['placeOrder'],
      cacheLookup: () => ({
        responseJson: JSON.stringify([
          {
            operationId: 'placeOrder',
            title: 'Mobile channel boundary order',
            description: 'Valid mobile order with quantity 10',
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            bodyJson: JSON.stringify({ note: 'Fast delivery', channel: 'MOBILE', quantity: 10 }),
            expectedStatus: 201,
          },
        ]),
        modelUsed: 'gemini-3.5-flash-lite',
      }),
    });
    const aiTc = hybrid.testCases.find((t) => t.source === 'HYBRID');
    assert.ok(aiTc);
    assert.equal(aiTc.istqbTechnique, 'BVA');

    // Deterministic 0-token QA Senior Review flags weak suite (e.g. only 1 test with STATUS_CODE)
    const weakOnly = [
      {
        ...hybrid.testCases[0],
        assertions: [{ id: 'only_status', type: 'STATUS_CODE' as const, expected: 201, description: '201' }],
      },
    ];
    const detReview = await reviewTestSuiteWithSeniorSkill(spec, weakOnly);
    assert.equal(detReview.usedAi, false);
    assert.equal(detReview.skillRoleUsed, 'qa-senior-reviewer');
    assert.ok(detReview.findings.length > 0);
    assert.ok(detReview.scorePct < 100);

    // AI-assisted QA Senior Review merges validated findings cleanly
    const aiReview = await reviewTestSuiteWithSeniorSkill(spec, weakOnly, undefined, {
      apiKeys: ['offline-key'],
      cacheLookup: () => ({
        responseJson: JSON.stringify({
          summary: 'Suite misses business calculation checks on placeOrder.',
          findings: [
            {
              severity: 'HIGH',
              ruleCode: 'ISTQB-ASSERT-DEPTH',
              operationId: 'placeOrder',
              message: 'Order totalAmount arithmetic is not asserted.',
              suggestion: 'Add SUM_EQUALS or JSON_PATH_GT assertion on $.totalAmount.',
            },
          ],
        }),
        modelUsed: 'gemini-3.5-flash-lite',
      }),
    });
    assert.equal(aiReview.usedAi, true);
    assert.ok(aiReview.findings.some((f) => f.ruleCode === 'ISTQB-ASSERT-DEPTH'));

    // Single-operation scope + Vietnamese language localization (Mentor single-API check & VI mode)
    const placeOrderTests = generateSchemaTestCases(spec, recipes, ['placeOrder'], {
      includeExtendedIstqb: true,
    });
    const scopedCov = computeIstqbObligationCoverage(spec, placeOrderTests, {
      includeExtendedIstqb: true,
      operationIds: ['placeOrder'],
    });
    assert.equal(scopedCov.operations.length, 1);
    assert.equal(scopedCov.overallCoveragePct, 100, 'Single-API scoped ISTQB coverage must reach 100% without penalizing unselected APIs');

    const scopedViReview = await reviewTestSuiteWithSeniorSkill(spec, placeOrderTests, undefined, {
      operationIds: ['placeOrder'],
      lang: 'vi',
    });
    assert.equal(scopedViReview.scorePct, 100, 'Single-API scoped QA Senior Review must score 100/100 when that API is fully covered');
    assert.equal(scopedViReview.findings.length, 0);
    assert.match(scopedViReview.summary, /Đánh giá QA Senior|nghĩa vụ ISTQB/i);

    let viCacheKey = '';
    const aiViReview = await reviewTestSuiteWithSeniorSkill(spec, placeOrderTests, undefined, {
      operationIds: ['placeOrder'],
      lang: 'vi',
      apiKeys: ['offline-key'],
      cacheLookup: (k) => {
        viCacheKey = k;
        return {
          responseJson: JSON.stringify({
            summary: 'Bộ kiểm thử của placeOrder đã bao phủ đầy đủ phân vùng biên BVA và xác thực 401.',
            findings: [],
          }),
          modelUsed: 'gemini-3.5-flash-lite',
        };
      },
    });
    assert.ok(viCacheKey.includes(':vi:'), `Expected Vietnamese language namespace in AI cache key, got ${viCacheKey}`);
    assert.match(aiViReview.summary, /bao phủ đầy đủ/);

    // Anti-hallucination filter & score consistency: reject AI claims contradicting actual category counts
    // and reflect valid advisory findings in scorePct (never 100/100 alongside unpenalized findings)
    const filteredReview = await reviewTestSuiteWithSeniorSkill(spec, placeOrderTests, undefined, {
      operationIds: ['placeOrder'],
      lang: 'vi',
      apiKeys: ['offline-key'],
      cacheLookup: () => ({
        responseJson: JSON.stringify({
          summary: 'Bộ kiểm thử của placeOrder đạt chuẩn ISTQB và có 1 gợi ý nâng cao.',
          findings: [
            {
              severity: 'HIGH',
              ruleCode: 'ISTQB_BALANCE',
              operationId: 'placeOrder',
              message: 'Thao tác placeOrder chưa có ca kiểm thử NEGATIVE dù có trường bắt buộc.',
              suggestion: 'Thêm test case NEGATIVE.',
            },
            {
              severity: 'MEDIUM',
              ruleCode: 'ASSERTION_DEPTH',
              operationId: 'placeOrder',
              message: 'Có thể bổ sung kiểm chứng giá trị cụ thể bằng JSON_PATH_EQUALS.',
              suggestion: 'Thêm JSON_PATH_EQUALS cho trường phản hồi quan trọng.',
            },
          ],
        }),
        modelUsed: 'gemini-3.5-flash-lite',
      }),
    });
    assert.ok(
      !filteredReview.findings.some((f) => f.ruleCode === 'ISTQB_BALANCE'),
      'Contradicted AI finding claiming zero NEGATIVE tests must be filtered out',
    );
    assert.equal(filteredReview.findings.length, 1);
    assert.equal(filteredReview.findings[0].severity, 'LOW');
    assert.equal(filteredReview.scorePct, 98, 'Score must deduct penalty after merging validated AI findings');
  });

  it('deduplicates redundant AI tests against schema cases (DK-01) and flags duplicate + Ajv-invalid cases in QA Senior Review (DK-03)', async () => {
    const spec = parseOpenApiSpec(ISTQB_SAMPLE_SPEC, { baseUrlOverride: 'http://localhost:3001' });
    const recipes = synthesizePrerequisiteRecipes(spec);
    const baseSchema = generateSchemaTestCases(spec, recipes, ['placeOrder'], { includeExtendedIstqb: false });
    const schemaPos = baseSchema.find((t) => t.category === 'POSITIVE')!;

    // DK-01: AI returns 1 exact duplicate of schemaPos + 1 distinct valid BOUNDARY test
    const dedupRes = await generateHybridTestSuite(spec, recipes, {
      operationIds: ['placeOrder'],
      deduplicateAgainstSchema: true,
      apiKeys: ['offline-key'],
      cacheLookup: () => ({
        responseJson: JSON.stringify([
          {
            operationId: 'placeOrder',
            title: 'Duplicate happy path order',
            description: 'Exact duplicate of schema positive test',
            category: 'POSITIVE',
            istqbTechnique: 'EP',
            bodyJson: JSON.stringify(schemaPos.request.body),
            expectedStatus: 201,
          },
          {
            operationId: 'placeOrder',
            title: 'Distinct mobile max quantity order',
            description: 'Unique semantic boundary scenario',
            category: 'BOUNDARY',
            istqbTechnique: 'BVA',
            bodyJson: JSON.stringify({
              ...(schemaPos.request.body as Record<string, unknown>),
              channel: 'MOBILE',
              quantity: 10,
            }),
            expectedStatus: 201,
          },
        ]),
        modelUsed: 'gemini-3.5-flash-lite',
      }),
    });
    const keptAi = dedupRes.testCases.filter((t) => t.source === 'HYBRID');
    assert.equal(keptAi.length, 1, `Expected duplicate AI test to be dropped, kept: ${keptAi.map((t) => t.title).join(', ')}`);
    assert.match(dedupRes.aiNote || '', /Deduplicated 1 duplicate AI test/);

    // DK-03: QA Senior Review catches both duplicate manual case and Ajv/status contract violation in Vietnamese
    const fullPlaceOrder = generateSchemaTestCases(spec, recipes, ['placeOrder'], { includeExtendedIstqb: true });
    const dupManual = {
      ...fullPlaceOrder[0],
      id: 'tc_manual_dup',
      stableId: 'TC-placeOrder-POS-901',
      source: 'MANUAL' as const,
      istqbRuleId: undefined,
    };
    const invalidManual = {
      ...fullPlaceOrder[0],
      id: 'tc_manual_bad_ajv',
      stableId: 'TC-placeOrder-POS-902',
      source: 'MANUAL' as const,
      istqbRuleId: undefined,
      request: {
        ...fullPlaceOrder[0].request,
        body: { quantity: 'not-an-integer' },
      },
      assertions: [{ id: 'bad_status', type: 'STATUS_CODE' as const, expected: 299, description: 'Invalid status' }],
    };

    const review = await reviewTestSuiteWithSeniorSkill(
      spec,
      [...fullPlaceOrder, dupManual, invalidManual],
      undefined,
      { operationIds: ['placeOrder'], lang: 'vi' },
    );
    const dupFinding = review.findings.find((f) => f.ruleCode === 'ISTQB-DUPLICATE-CASE');
    const ajvFinding = review.findings.find((f) => f.ruleCode === 'AJV-CONTRACT-INVALID');
    assert.ok(dupFinding, `Expected ISTQB-DUPLICATE-CASE finding, got: ${JSON.stringify(review.findings)}`);
    assert.equal(dupFinding.testStableId, 'TC-placeOrder-POS-901');
    assert.match(dupFinding.message, /trùng lặp/);
    assert.ok(ajvFinding, `Expected AJV-CONTRACT-INVALID finding, got: ${JSON.stringify(review.findings)}`);
    assert.equal(ajvFinding.testStableId, 'TC-placeOrder-POS-902');
    assert.match(ajvFinding.message, /Ajv\/DAG/);
    assert.ok(review.scorePct < 100);
  });
});

