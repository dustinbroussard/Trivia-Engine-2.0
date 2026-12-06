import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getEnvDefaultSettings } from '../src/server/config.ts';
import { assertModelAllowed } from '../src/server/openrouter.ts';
import {
  EngineStore,
  PublicGameQuestionSchema,
  evaluateFactAgainstLedger,
} from '../src/server/storage/index.ts';
import { getAllPrompts } from '../src/server/promptsManager.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'te2-engine-test-'));
const engineDbPath = path.join(tmpDir, 'engine.sqlite');

describe('OpenRouter Guard, SQLite Ledger, Prompts & Part 9 Export Schema', () => {
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks paid OpenRouter models when FREE_MODELS_ONLY strict mode is enabled', async () => {
    const settings = {
      ...getEnvDefaultSettings(),
      free_models_only: true,
      allow_paid_models: false,
    };

    await assert.rejects(
      () => assertModelAllowed('openai/gpt-4o', settings),
      /blocked|zero-cost/i,
    );

    const freeRouterInfo = await assertModelAllowed('openrouter/free', settings);
    assert.ok(freeRouterInfo === undefined || freeRouterInfo.is_free === true);
  });

  it('loads all 6 modular markdown prompts from server/prompts', () => {
    const prompts = getAllPrompts();
    assert.equal(prompts.length, 6);
    assert.equal(prompts[0].filename, 'stage-01-discovery.md');
    assert.equal(prompts[5].filename, 'stage-06-final-audit.md');
    assert.ok(prompts[1].content.includes('Zero Material Doubt'));
  });

  it('commits approved Stage 6 question + fact ledger atomically and blocks duplicates', async () => {
    const store = new EngineStore(engineDbPath);
    await store.saveSettings({ storage_backend: 'sqlite' });

    const candidate = {
      question: {
        category: 'Art & Music' as const,
        subcategory: 'Classical Music',
        difficulty: 'medium' as const,
        question: 'Which composer originally titled Symphony No. 3 "Bonaparte" before scratching out the dedication?',
        choices: [
          'Ludwig van Beethoven',
          'Wolfgang Amadeus Mozart',
          'Franz Schubert',
          'Johannes Brahms',
        ] as [string, string, string, string],
        correctIndex: 0 as const,
        explanation: 'Beethoven scratched out Napoleon’s name on the Eroica title page in 1804.',
        tags: ['classical', 'beethoven', 'symphony'],
        status: 'verified' as const,
        sourceType: 'Curated Verified Fact' as const,
        presentation: {
          questionStyled: 'Before renaming it Eroica, which composer violently scratched "Bonaparte" off the title page of his Third Symphony?',
          explanationStyled: 'Ludwig van Beethoven famously tore through the title page in 1804 after Napoleon declared himself Emperor.',
          hostLeadIn: 'Wait until you hear about this musical breakup.',
          wrongAnswerQuips: [
            'Wrong composer — Mozart had already passed away in 1791.',
            'Not Schubert — this symphony belongs to 1804.',
            'Brahms came decades later.',
          ] as [string, string, string],
        },
      },
      ledgerEntry: {
        fact_statement: 'Ludwig van Beethoven originally dedicated Symphony No. 3 Eroica to Napoleon Bonaparte in 1804 before erasing his name.',
        category: 'Art & Music' as const,
        subcategory: 'Classical Music',
        subject_entities: ['Ludwig van Beethoven', 'Napoleon Bonaparte', 'Symphony No. 3'],
        discovery_id: 'DISC-TEST-001',
        source_refs: ['https://www.britannica.com/topic/Eroica-Symphony'],
      },
      provenance: {
        run_id: 'RUN-TEST-001',
        discovery_id: 'DISC-TEST-001',
        approved_factual_statement: 'Beethoven scratched Napoleon’s name from Eroica in 1804.',
        verified_claims: ['Original dedication was Bonaparte', 'Renamed Sinfonia Eroica'],
        evidence: [
          {
            title: 'Eroica Symphony',
            publisher: 'Britannica',
            url: 'https://www.britannica.com/topic/Eroica-Symphony',
            source_type: 'Secondary',
            directly_inspected: true,
            specific_support: 'Describes Beethoven erasing the dedication in 1804.',
          },
        ],
        verification_basis: 'Corroborated by authoritative music history archive.',
      },
    };

    const first = await store.commitApprovedBatch([candidate]);
    assert.equal(first.approvedQuestions.length, 1);
    assert.equal(first.ledgerEntries.length, 1);
    assert.equal(first.duplicateBlockedCount, 0);

    // Validate exported question strictly against Part 9 Zod schema
    const exported = first.approvedQuestions[0];
    PublicGameQuestionSchema.parse(exported);
    assert.equal(exported.status, 'verified');
    assert.equal(exported.sourceType, 'Curated Verified Fact');
    assert.equal(exported.category, 'Art & Music');

    // Attempt to commit the same factual claim again -> must be blocked
    const second = await store.commitApprovedBatch([candidate]);
    assert.equal(second.approvedQuestions.length, 0);
    assert.equal(second.duplicateBlockedCount, 1);

    // Ledger duplicate check classifies reworded statement cleanly
    const ledger = await store.getLedger();
    const check = evaluateFactAgainstLedger(
      'Beethoven removed Napoleon Bonaparte dedication from Symphony No 3 Eroica in 1804',
      ledger,
      ['Ludwig van Beethoven'],
    );
    assert.equal(check.classification, 'DUPLICATE');

    const distinctRelated = evaluateFactAgainstLedger(
      'Ludwig van Beethoven conducted the premiere of his Ninth Symphony in Vienna in May 1824.',
      ledger,
      ['Ludwig van Beethoven'],
    );
    assert.equal(distinctRelated.classification, 'RELATED');
  });
});
