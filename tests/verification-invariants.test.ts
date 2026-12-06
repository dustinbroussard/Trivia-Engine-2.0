import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanStage2Evidence,
  finalRetrievalStatus,
  hasIndependentRetrievedEvidence,
  resolveVerifiedLedgerStatement,
  stage6MatchesVerifiedContent,
  type RetrievedEvidenceMetadata,
} from '../src/server/verification.ts';

const claims = [
  {
    title: 'First source', publisher: 'Publisher', url: 'https://example.org/fact',
    source_type: 'Primary', specific_support: 'States the date.',
  },
  {
    title: 'Second source', publisher: 'Publisher', url: 'https://archive.example.net/fact',
    source_type: 'Secondary', specific_support: 'Confirms the date.',
  },
];

function retrieval(url: string, status = 'retrieved', contentHash = 'sha256-a'): RetrievedEvidenceMetadata {
  return { canonicalUrl: url, status, contentHash, domain: new URL(url).hostname, title: new URL(url).hostname };
}

describe('server-side verification invariants', () => {
  it('rejects a model-only directly_inspected assertion', () => {
    const cleaned = cleanStage2Evidence(claims, []);
    assert.equal(cleaned.length, 0);
    assert.equal(hasIndependentRetrievedEvidence(cleaned), false);
  });

  it('accepts inspection only for a matching successfully retrieved server document', () => {
    const cleaned = cleanStage2Evidence(claims, [
      retrieval('https://example.org/fact'),
      retrieval('https://archive.example.net/fact', 'opened'),
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].directly_inspected, true);
    assert.equal(cleaned[0].inspection_status, 'retrieved');
    assert.equal(cleaned[0].content_hash, 'sha256-a');
    assert.equal(hasIndependentRetrievedEvidence(cleaned), false);
  });

  it('requires two distinct underlying retrieved sources for corroboration', () => {
    const duplicate = cleanStage2Evidence(
      [claims[0], { ...claims[1], url: 'https://example.org/fact?utm_source=mirror' }],
      [retrieval('https://example.org/fact')],
    );
    assert.equal(hasIndependentRetrievedEvidence(duplicate), false);

    const independent = cleanStage2Evidence(claims, [
      retrieval('https://example.org/fact'),
      retrieval('https://archive.example.net/fact', 'retrieved', 'sha256-b'),
    ]);
    assert.equal(hasIndependentRetrievedEvidence(independent), true);

    const syndicated = cleanStage2Evidence(claims, [
      retrieval('https://example.org/fact', 'retrieved', 'same-document'),
      retrieval('https://archive.example.net/fact', 'retrieved', 'same-document'),
    ]);
    assert.equal(hasIndependentRetrievedEvidence(syndicated), false);
  });

  it('does not let cached or failed retrieval results satisfy fresh final verification', () => {
    const cached = cleanStage2Evidence(claims, [
      retrieval('https://example.org/fact', finalRetrievalStatus('retrieved', true)),
      retrieval('https://archive.example.net/fact', finalRetrievalStatus('retrieved', true)),
    ]);
    assert.equal(hasIndependentRetrievedEvidence(cached), false);

    const unavailable = cleanStage2Evidence(claims, [
      retrieval('https://example.org/fact', 'inaccessible'),
      retrieval('https://archive.example.net/fact', 'opened'),
    ]);
    assert.equal(hasIndependentRetrievedEvidence(unavailable), false);
  });

  it('rejects Stage 6 factual drift and ledger proposition changes', () => {
    const verified = {
      question: 'Which year did the event occur?',
      choices: ['1843', '1844', '1845', '1846'],
      correctIndex: 0,
      explanation: 'The event occurred in 1843 according to the archive.',
      approved_factual_statement: 'The event occurred in 1843.',
    };
    const fact = 'The event occurred in 1843.';
    assert.equal(stage6MatchesVerifiedContent(verified, verified, fact, fact), true);
    assert.equal(resolveVerifiedLedgerStatement(fact, ' The event occurred in 1843! '), fact);
    assert.equal(resolveVerifiedLedgerStatement(fact, 'The event occurred in 1844.'), null);
    assert.equal(stage6MatchesVerifiedContent({ ...verified, correctIndex: 1 }, verified, fact, fact), false);
    assert.equal(stage6MatchesVerifiedContent(verified, verified, fact, 'The event occurred in 1844.'), false);
    assert.equal(stage6MatchesVerifiedContent(verified, { ...verified, approved_factual_statement: 'The event occurred in 1844.' }, fact, fact), false);
  });
});
