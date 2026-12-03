import crypto from 'crypto';
import type { FetchedPage } from '../../shared/types.ts';
import {
  assertSafePublicUrl,
  extractReadableDocument,
  isSupportedContentType,
} from '../security.ts';

const FETCH_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap

export async function fetchPublicWebPage(
  rawUrl: string,
  providerUsed = 'direct-http',
): Promise<FetchedPage> {
  const retrievedAt = new Date().toISOString();
  let canonicalUrl = rawUrl;
  try {
    const safe = await assertSafePublicUrl(rawUrl);
    canonicalUrl = safe.canonicalUrl;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let res: Response;
    try {
      res = await fetch(safe.url.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'TriviaEngineResearchBot/2.0 (Educational Fact Verification)',
          Accept: 'text/html,application/xhtml+xml,text/plain,application/pdf;q=0.8',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    // Re-check final redirect target for SSRF safety
    const finalSafe = await assertSafePublicUrl(res.url || canonicalUrl);
    canonicalUrl = finalSafe.canonicalUrl;

    const contentType = res.headers.get('content-type') || 'text/html';
    if (!res.ok) {
      return {
        url: rawUrl,
        canonicalUrl,
        title: safe.url.hostname,
        retrievedText: '',
        retrievedAt,
        httpStatus: res.status,
        contentHash: '',
        providerUsed,
        extractionStatus: 'inaccessible',
        error: `HTTP ${res.status} while fetching source`,
      };
    }

    if (!isSupportedContentType(contentType)) {
      return {
        url: rawUrl,
        canonicalUrl,
        title: safe.url.hostname,
        retrievedText: '',
        retrievedAt,
        httpStatus: res.status,
        contentHash: '',
        providerUsed,
        extractionStatus: 'inaccessible',
        error: `Unsupported content type: ${contentType}`,
      };
    }

    const contentLength = Number(res.headers.get('content-length') || '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      return {
        url: rawUrl,
        canonicalUrl,
        title: safe.url.hostname,
        retrievedText: '',
        retrievedAt,
        httpStatus: res.status,
        contentHash: '',
        providerUsed,
        extractionStatus: 'inaccessible',
        error: 'Response exceeds 2 MB safety limit.',
      };
    }

    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            await reader.cancel();
            chunks.push(value.subarray(0, Math.max(0, MAX_RESPONSE_BYTES - (totalBytes - value.byteLength))));
            break;
          }
          chunks.push(value);
        }
      }
    }

    const buffer = Buffer.concat(chunks);
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
    const extracted = extractReadableDocument(buffer, contentType, canonicalUrl);

    return {
      url: rawUrl,
      canonicalUrl,
      title: extracted.title,
      publisher: extracted.publisher,
      retrievedText: extracted.text,
      publishedAt: extracted.publishedAt,
      retrievedAt,
      httpStatus: res.status,
      contentHash,
      providerUsed,
      extractionStatus: extracted.text.length >= 40 ? 'retrieved' : 'opened',
      passageLocations: extracted.passageLocations,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to fetch source URL.';
    return {
      url: rawUrl,
      canonicalUrl,
      title: rawUrl,
      retrievedText: '',
      retrievedAt,
      httpStatus: 0,
      contentHash: '',
      providerUsed,
      extractionStatus: 'inaccessible',
      error: message,
    };
  }
}
