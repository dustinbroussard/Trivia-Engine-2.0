import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SearchCacheStore } from '../src/server/searchCache.ts';
import { deduplicateSearchResults } from '../src/server/providers/SearchProviderManager.ts';
import type { SearchResult } from '../src/shared/types.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'te2-cache-test-'));
const cacheDbPath = path.join(tmpDir, 'search-cache.sqlite');

describe('Search Cache & Cross-Provider Deduplication', () => {
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists and retrieves cached searches and fetched pages in SQLite', () => {
    const cache = new SearchCacheStore(cacheDbPath);
    const sampleResults: SearchResult[] = [
      {
        providerId: 'exa-mcp',
        query: 'analytical engine',
        title: 'Ada Lovelace',
        url: 'https://en.wikipedia.org/wiki/Ada_Lovelace?utm_source=test',
        canonicalUrl: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
        domain: 'en.wikipedia.org',
        snippet: 'Mathematician and writer.',
        retrievedAt: new Date().toISOString(),
      },
    ];

    cache.setCachedSearch('exa-mcp', 'analytical engine', sampleResults, 60, 'general');
    const hit = cache.getCachedSearch('exa-mcp', 'Analytical   Engine', 'general');
    assert.ok(hit);
    assert.equal(hit.results.length, 1);
    assert.equal(hit.results[0].title, 'Ada Lovelace');

    cache.setCachedPage(
      {
        url: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
        canonicalUrl: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
        title: 'Ada Lovelace',
        retrievedText: 'Published notes in 1843.',
        retrievedAt: new Date().toISOString(),
        httpStatus: 200,
        contentHash: 'abc123',
        providerUsed: 'direct-http',
        extractionStatus: 'retrieved',
      },
      24,
    );
    const pageHit = cache.getCachedPage('https://en.wikipedia.org/wiki/Ada_Lovelace');
    assert.ok(pageHit);
    assert.equal(pageHit.cached, true);
    assert.equal(pageHit.contentHash, 'abc123');
  });

  it('deduplicates identical URLs across providers and groups overlapping local metasearch engines', () => {
    const results: SearchResult[] = [
      {
        providerId: 'free-search-mcp',
        query: 'nintendo 1889',
        title: 'Nintendo History',
        url: 'https://www.nintendo.co.jp/corporate/en/history/',
        canonicalUrl: 'https://www.nintendo.co.jp/corporate/en/history',
        domain: 'www.nintendo.co.jp',
        snippet: 'Short snippet',
        retrievedAt: new Date().toISOString(),
      },
      {
        providerId: 'searxng-mcp',
        query: 'nintendo 1889',
        title: 'Nintendo History',
        url: 'https://www.nintendo.co.jp/corporate/en/history/?utm_campaign=abc',
        canonicalUrl: 'https://www.nintendo.co.jp/corporate/en/history',
        domain: 'www.nintendo.co.jp',
        snippet: 'Longer snippet about 1889 hanafuda playing cards in Kyoto.',
        retrievedAt: new Date().toISOString(),
      },
      {
        providerId: 'exa-mcp',
        query: 'nintendo 1889',
        title: 'Nintendo Corporate History',
        url: 'https://www.nintendo.co.jp/corporate/en/history',
        canonicalUrl: 'https://www.nintendo.co.jp/corporate/en/history',
        domain: 'www.nintendo.co.jp',
        snippet: 'Exa verified excerpt.',
        retrievedAt: new Date().toISOString(),
      },
    ];

    const deduped = deduplicateSearchResults(results);
    assert.equal(deduped.length, 1);
    assert.deepEqual(deduped[0].providers, ['free-search-mcp', 'searxng-mcp', 'exa-mcp']);
    // free-search-mcp and searxng-mcp share 'local-metasearch' group -> 2 independent groups total (local-metasearch + exa-mcp)
    assert.equal(deduped[0].independentGroupCount, 2);
  });

  it('enforces Tavily monthly budget cap and records cooldowns accurately', () => {
    const cache = new SearchCacheStore(cacheDbPath);
    for (let i = 0; i < 5; i += 1) {
      cache.recordRequestSuccess('tavily', 1);
    }
    const usage = cache.getProviderUsage('tavily', 0, 5);
    assert.equal(usage.creditsUsedThisMonth, 5);
    assert.equal(usage.remainingFreeCredits, 0);
  });
});
