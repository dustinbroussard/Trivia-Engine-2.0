import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { StageNumber, StagePromptRecord, StagePromptVersion } from '../shared/types.ts';
import { engineStore } from './storage/index.ts';

interface StagePromptMeta {
  stage: StageNumber;
  filename: string;
  title: string;
}

const PROMPTS_DIR = path.resolve(process.cwd(), 'server', 'prompts');

const STAGE_PROMPT_FILES: StagePromptMeta[] = [
  { stage: 1, filename: 'stage-01-discovery.md', title: 'Stage 1 — Discovery Researcher' },
  { stage: 2, filename: 'stage-02-verification.md', title: 'Stage 2 — Independent Research Verifier' },
  { stage: 3, filename: 'stage-03-question-writer.md', title: 'Stage 3 — Question Writer' },
  { stage: 4, filename: 'stage-04-question-editor.md', title: 'Stage 4 — Adversarial Question Editor' },
  { stage: 5, filename: 'stage-05-styling-humor.md', title: 'Stage 5 — Styling & Humor Specialist' },
  { stage: 6, filename: 'stage-06-final-audit.md', title: 'Stage 6 — Final Verification & Comedy Auditor' },
];

function hashPrompt(content: string): string {
  return crypto.createHash('sha256').update(content.trim()).digest('hex').slice(0, 16);
}

function getMeta(stage: StageNumber): StagePromptMeta {
  const found = STAGE_PROMPT_FILES.find((m) => m.stage === stage);
  if (!found) {
    throw new Error(`Unsupported pipeline stage: ${stage}`);
  }
  return found;
}

function readDiskPrompt(filename: string): string {
  const filePath = path.join(PROMPTS_DIR, filename);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing stage prompt file: server/prompts/${filename}`);
  }
  return fs.readFileSync(filePath, 'utf-8');
}

function writeDiskPrompt(filename: string, content: string): void {
  if (!fs.existsSync(PROMPTS_DIR)) {
    fs.mkdirSync(PROMPTS_DIR, { recursive: true });
  }
  const filePath = path.join(PROMPTS_DIR, filename);
  fs.writeFileSync(filePath, content, 'utf-8');
}

function ensureStageInitialized(meta: StagePromptMeta): {
  content: string;
  history: StagePromptVersion[];
} {
  let history = engineStore.getPromptHistory(meta.stage);
  const diskContent = readDiskPrompt(meta.filename);
  const diskHash = hashPrompt(diskContent);

  if (history.length === 0) {
    const seeded = engineStore.savePromptVersion(
      meta.stage,
      diskContent,
      diskHash,
      'Initial markdown prompt from server/prompts',
    );
    history = [seeded];
    return { content: diskContent, history };
  }

  const latest = history[0];
  // If file on disk was manually edited locally, record a new version transparently
  if (latest.hash !== diskHash) {
    const updated = engineStore.savePromptVersion(
      meta.stage,
      diskContent,
      diskHash,
      'Synchronized from server/prompts markdown edit',
    );
    history = [updated, ...history];
    return { content: diskContent, history };
  }

  return { content: latest.content, history };
}

export function getPrompt(stage: StageNumber): StagePromptRecord {
  const meta = getMeta(stage);
  const { content, history } = ensureStageInitialized(meta);
  const latest = history[0];
  return {
    stage: meta.stage,
    filename: meta.filename,
    title: meta.title,
    content,
    version: latest?.version ?? 1,
    hash: latest?.hash ?? hashPrompt(content),
    updated_at: latest?.updated_at ?? new Date().toISOString(),
    history,
  };
}

export function getAllPrompts(): StagePromptRecord[] {
  return STAGE_PROMPT_FILES.map((meta) => getPrompt(meta.stage));
}

export function updatePrompt(
  stage: StageNumber,
  content: string,
  note?: string,
): StagePromptRecord {
  const clean = content.trim();
  if (clean.length < 40) {
    throw new Error('Stage prompt content must be at least 40 characters.');
  }
  const meta = getMeta(stage);
  const nextContent = `${clean}\n`;
  const nextHash = hashPrompt(nextContent);

  const existing = getPrompt(stage);
  if (existing.hash === nextHash) {
    return existing;
  }

  writeDiskPrompt(meta.filename, nextContent);
  engineStore.savePromptVersion(
    stage,
    nextContent,
    nextHash,
    note?.trim() || 'Updated via Prompt Manager',
  );
  return getPrompt(stage);
}

export function restorePromptVersion(
  stage: StageNumber,
  targetVersion: number,
): StagePromptRecord {
  const meta = getMeta(stage);
  const history = engineStore.getPromptHistory(stage);
  const match = history.find((v) => v.version === targetVersion);
  if (!match) {
    throw new Error(`Prompt version v${targetVersion} not found for Stage ${stage}.`);
  }
  writeDiskPrompt(meta.filename, match.content);
  engineStore.savePromptVersion(
    stage,
    match.content,
    match.hash,
    `Restored from version v${targetVersion}`,
  );
  return getPrompt(stage);
}

export function getPromptVersionsStamp(): Record<StageNumber, { version: number; hash: string }> {
  const prompts = getAllPrompts();
  const stamp = {} as Record<StageNumber, { version: number; hash: string }>;
  for (const p of prompts) {
    stamp[p.stage] = { version: p.version, hash: p.hash };
  }
  return stamp;
}
