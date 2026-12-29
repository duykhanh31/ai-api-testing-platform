import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_QA_SKILL_ROLES,
  buildSkillBoundedPrompt,
  listAllQaSkills,
  loadQaSkill,
} from '../src/services/skillLoader.ts';

describe('ST-02: Role-Bounded QA SKILL.md Loader', () => {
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
});
