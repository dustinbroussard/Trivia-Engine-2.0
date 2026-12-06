import type { EvidenceItem } from '../shared/types.ts';
import { canonicalizeUrl, sanitizeHttpUrl } from './security.ts';

export type RetrievedEvidenceMetadata = {
  canonicalUrl: string;
  contentHash: string;
  status: string;
  domain: string;
  title: string;
};

export function finalRetrievalStatus(status: string, cached: boolean | undefined): string {
  return cached ? 'cached' : status;
}

/** Resolve evidence trust exclusively from server retrieval records, never model fields. */
export function cleanStage2Evidence(
  evidence: Array<Pick<EvidenceItem, 'url' | 'title' | 'publisher' | 'source_type' | 'specific_support'>>,
  retrieved: RetrievedEvidenceMetadata[],
): EvidenceItem[] {
  const byUrl = new Map(retrieved.map((item) => [item.canonicalUrl, item]));
  return evidence.flatMap((item) => {
    const url = sanitizeHttpUrl(item.url);
    const canonicalUrl = url ? canonicalizeUrl(url) : null;
    const inspected = canonicalUrl ? byUrl.get(canonicalUrl) : undefined;
    if (!url || !inspected || inspected.status !== 'retrieved' || !inspected.contentHash) return [];
    return [{
      title: inspected.title.trim() || item.title.trim(),
      publisher: item.publisher.trim(),
      url: inspected.canonicalUrl,
      source_type: item.source_type.trim(),
      directly_inspected: true,
      inspection_status: 'retrieved' as const,
      content_hash: inspected.contentHash,
      specific_support: item.specific_support.trim(),
    }];
  });
}

export function hasIndependentRetrievedEvidence(evidence: EvidenceItem[]): boolean {
  const sources: Array<{ url: string; domain: string; hash: string; title: string }> = [];
  for (const item of evidence) {
    if (!item.directly_inspected || item.inspection_status !== 'retrieved' || !item.content_hash) continue;
    const canonical = canonicalizeUrl(item.url);
    if (!canonical || sources.some((source) => source.url === canonical)) continue;
    try {
      const hostname = new URL(canonical).hostname.toLowerCase().replace(/^www\./, '');
      const labels = hostname.split('.');
      const multiPartSuffixes = new Set(['co.uk', 'org.uk', 'com.au', 'net.au', 'co.nz', 'com.br', 'co.jp']);
      const suffix = labels.slice(-2).join('.');
      const domain = multiPartSuffixes.has(suffix) ? labels.slice(-3).join('.') : suffix;
      const tokens = new Set(item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((t) => t.length > 2));
      const syndicated = sources.some((source) => {
        const existingTokens = new Set(source.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((t) => t.length > 2));
        let overlap = 0;
        for (const token of tokens) if (existingTokens.has(token)) overlap += 1;
        const titleSimilarity = tokens.size && existingTokens.size
          ? overlap / Math.min(tokens.size, existingTokens.size)
          : 0;
        return source.domain === domain || source.hash === item.content_hash || titleSimilarity >= 0.85;
      });
      if (!syndicated) sources.push({ url: canonical, domain, hash: item.content_hash, title: item.title });
    } catch {
      // Invalid URLs do not contribute corroboration.
    }
  }
  return sources.length >= 2;
}

function sameText(a: string, b: string): boolean {
  return a.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() ===
    b.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Always preserve the Stage 2 proposition; reject any Stage 6 ledger rewrite. */
export function resolveVerifiedLedgerStatement(proposition: string, requested?: string): string | null {
  if (!requested || !requested.trim()) return proposition;
  return sameText(requested, proposition) ? proposition : null;
}

/** Stage 6 may approve or reject, but cannot rewrite Stage 5's factual fields or proposition. */
export function stage6MatchesVerifiedContent(
  candidate: { question: string; choices: string[]; correctIndex: number; explanation: string },
  staged: { question: string; choices: string[]; correctIndex: number; explanation: string; approved_factual_statement?: string },
  proposition: string,
  ledgerStatement: string | undefined,
): boolean {
  return sameText(candidate.question, staged.question) &&
    candidate.choices.length === staged.choices.length &&
    candidate.choices.every((choice, i) => sameText(choice, staged.choices[i])) &&
    candidate.correctIndex === staged.correctIndex &&
    sameText(candidate.explanation, staged.explanation) &&
    (!staged.approved_factual_statement || sameText(staged.approved_factual_statement, proposition)) &&
    resolveVerifiedLedgerStatement(proposition, ledgerStatement) !== null;
}
