import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { QaSkillRole } from '../../../shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_ROOT = path.resolve(__dirname, '../../skills');

export const ALL_QA_SKILL_ROLES: readonly QaSkillRole[] = [
  'qa-srs-mapper',
  'qa-test-data-engineer',
  'qa-testcase-generator',
  'qa-senior-reviewer',
  'qa-expert-impact',
] as const;

const REQUIRED_SECTIONS = [
  '## Role',
  '## Input Contract',
  '## Mandatory Rules',
  '## Hard Prohibitions',
  '## Strict Output Schema',
] as const;

export interface LoadedQaSkill {
  role: QaSkillRole;
  name: string;
  version: string;
  description: string;
  instructions: string;
  sha256: string;
  filePath: string;
}

const skillCache = new Map<QaSkillRole, LoadedQaSkill>();

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: normalized };
  }
  const meta: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      meta[key] = val;
    }
  }
  return { meta, body: match[2].trim() };
}

export function loadQaSkill(role: QaSkillRole): LoadedQaSkill {
  const cached = skillCache.get(role);
  if (cached) return cached;

  const filePath = path.join(SKILLS_ROOT, role, 'SKILL.md');
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required QA skill definition at ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  const { meta, body } = parseFrontmatter(raw);

  for (const section of REQUIRED_SECTIONS) {
    if (!body.includes(section)) {
      throw new Error(`Invalid SKILL.md for ${role}: missing required section "${section}"`);
    }
  }

  const normalizedFull = raw.replace(/\r\n/g, '\n').trim();
  const sha256 = crypto.createHash('sha256').update(normalizedFull).digest('hex').slice(0, 16);

  const loaded: LoadedQaSkill = {
    role,
    name: meta.name || role,
    version: meta.version || '1.0.0',
    description: meta.description || '',
    instructions: body,
    sha256,
    filePath,
  };
  skillCache.set(role, loaded);
  return loaded;
}

export function listAllQaSkills(): LoadedQaSkill[] {
  return ALL_QA_SKILL_ROLES.map((role) => loadQaSkill(role));
}

export function buildSkillBoundedPrompt(
  role: QaSkillRole,
  taskPayload: unknown,
  extraRuleLines: string[] = [],
  payloadHeading = '## Task Input JSON',
): {
  role: QaSkillRole;
  skillName: string;
  skillHash: string;
  prompt: string;
} {
  const skill = loadQaSkill(role);
  const extraBlock =
    extraRuleLines.length > 0
      ? `\n\n## Runtime Guardrails\n${extraRuleLines.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
      : '';

  const prompt = `[ACTIVE QA ROLE SKILL: ${skill.name} (${skill.role}@v${skill.version} · hash:${skill.sha256})]
Follow every rule and prohibition in this SKILL.md strictly. Do not operate outside this framework.

${skill.instructions}${extraBlock}

${payloadHeading}
${JSON.stringify(taskPayload)}`;

  return {
    role: skill.role,
    skillName: skill.name,
    skillHash: skill.sha256,
    prompt,
  };
}

export const BUNDLED_SRS_EXAMPLES: Record<string, { fileName: string; label: string }> = {
  'minishop-ieee830': {
    fileName: 'MiniShop_SRS_v1.md',
    label: 'MiniShop V1 — IEEE-830 Structured SRS (.md)',
  },
  'minishop-userstories-vi': {
    fileName: 'MiniShop_Freeform_UserStories_VI.md',
    label: 'MiniShop — BA User Stories & Gherkin Tiếng Việt Tự Do (.md)',
  },
  'minishop-table-vi': {
    fileName: 'MiniShop_BA_Table_VI.md',
    label: 'MiniShop — Bảng Yêu Cầu BA Tiếng Việt (.md)',
  },
  'petstore-ieee830': {
    fileName: 'Petstore_SRS_v3.md',
    label: 'Swagger Petstore v3 — IEEE-830 SRS (.md)',
  },
  'petstore-freeform-en': {
    fileName: 'Petstore_Freeform_Requirements_EN.txt',
    label: 'Swagger Petstore v3 — Freeform "Shall" Requirements (.txt)',
  },
  'commerce-v1-v2': {
    fileName: 'Commerce_SRS_v1_v2.md',
    label: 'Commerce Contract V2.2/V2.3 — Regression SRS (.md)',
  },
};

export function loadBundledSrsExample(slug: string): { fileName: string; content: string } | null {
  const entry = BUNDLED_SRS_EXAMPLES[slug];
  if (!entry) return null;
  const filePath = path.join(SKILLS_ROOT, 'qa-srs-mapper', 'templates', entry.fileName);
  if (!fs.existsSync(filePath)) return null;
  return {
    fileName: entry.fileName,
    content: fs.readFileSync(filePath, 'utf-8'),
  };
}

export function loadBundledSrsTemplate(templateName: 'minishop' | 'commerce'): {
  title: string;
  content: string;
} {
  const fileName =
    templateName === 'commerce' ? 'Commerce_SRS_v1_v2.md' : 'MiniShop_SRS_v1.md';
  const filePath = path.join(SKILLS_ROOT, 'qa-srs-mapper', 'templates', fileName);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Bundled SRS template not found: ${filePath}`);
  }
  return {
    title:
      templateName === 'commerce'
        ? 'Commerce Contract V1/V2 — Software Requirements Specification'
        : 'Mini Shop V1 — Software Requirements Specification (IEEE-830)',
    content: fs.readFileSync(filePath, 'utf-8'),
  };
}
