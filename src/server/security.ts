import dns from 'dns/promises';
import net from 'net';
import * as cheerio from 'cheerio';
import type { RuntimeMode } from '../shared/types.ts';

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref',
]);

const PRIVATE_HOSTNAME_SUFFIXES = ['.local', '.internal', '.localhost', '.home', '.arpa', '.lan'];

export function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === 'localhost' || clean === '::1' || clean === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (clean === '127.0.0.1' || clean.startsWith('127.')) {
    return true;
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (version === 6) {
    if (clean === '::' || clean === '::1' || clean === '0:0:0:0:0:0:0:1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(clean.slice(7));
    }
    return false;
  }

  return false;
}

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    const qs = parsed.searchParams.toString();
    parsed.search = qs ? `?${qs}` : '';
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function sanitizeHttpUrl(url: string | undefined): string {
  if (!url || typeof url !== 'string') return '';
  return canonicalizeUrl(url);
}

export function validatePublicFetchUrlSync(rawUrl: string): {
  ok: boolean;
  canonicalUrl: string;
  parsed?: URL;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, canonicalUrl: '', reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      canonicalUrl: '',
      reason: `Blocked unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`,
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, canonicalUrl: '', reason: 'Blocked URL containing embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, canonicalUrl: '', reason: 'Missing hostname in URL.' };
  }

  if (isLoopbackHost(host)) {
    return {
      ok: false,
      canonicalUrl: '',
      reason: `Blocked loopback destination "${host}" for webpage fetching.`,
    };
  }

  for (const suffix of PRIVATE_HOSTNAME_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return {
        ok: false,
        canonicalUrl: '',
        reason: `Blocked internal network hostname "${host}".`,
      };
    }
  }

  if (net.isIP(host.replace(/^\[|\]$/g, '')) && isPrivateOrReservedIp(host)) {
    return {
      ok: false,
      canonicalUrl: '',
      reason: `Blocked private or link-local IP address "${host}".`,
    };
  }

  const canonicalUrl = canonicalizeUrl(parsed.toString());
  if (!canonicalUrl) {
    return { ok: false, canonicalUrl: '', reason: 'Could not canonicalize URL.' };
  }

  return { ok: true, canonicalUrl, parsed };
}

export async function assertSafePublicUrl(rawUrl: string): Promise<{
  canonicalUrl: string;
  url: URL;
}> {
  const syncCheck = validatePublicFetchUrlSync(rawUrl);
  if (!syncCheck.ok || !syncCheck.parsed) {
    throw new Error(syncCheck.reason || 'Blocked unsafe URL.');
  }

  const host = syncCheck.parsed.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(host)) {
    try {
      const addresses = await dns.lookup(host, { all: true });
      for (const addr of addresses) {
        if (isPrivateOrReservedIp(addr.address)) {
          throw new Error(
            `Blocked destination "${host}" resolving to private/internal address.`,
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Blocked destination')) {
        throw err;
      }
      // If DNS lookup fails transiently, fetch will surface an inaccessible network error cleanly
    }
  }

  return { canonicalUrl: syncCheck.canonicalUrl, url: syncCheck.parsed };
}

export function validateMcpEndpointUrl(
  rawUrl: string,
  runtimeMode: RuntimeMode,
  allowLocalLoopback: boolean,
): { ok: boolean; reason?: string; isLoopback: boolean } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, reason: 'Endpoint URL is not configured.', isLoopback: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid MCP endpoint URL.', isLoopback: false };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: 'MCP endpoint must use http or https.',
      isLoopback: false,
    };
  }
  const loopback = isLoopbackHost(parsed.hostname);
  if (loopback && (!allowLocalLoopback || runtimeMode === 'preview')) {
    return {
      ok: false,
      reason: 'Local loopback MCP service cannot be reached from hosted preview mode.',
      isLoopback: true,
    };
  }
  return { ok: true, isLoopback: loopback };
}

const SAFE_TEXT_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/pdf',
];

export function isSupportedContentType(contentTypeHeader: string | null): boolean {
  if (!contentTypeHeader) return true;
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  return SAFE_TEXT_CONTENT_TYPES.some((allowed) => mime === allowed || mime.startsWith('text/'));
}

export function extractReadableDocument(
  rawBody: string | Buffer,
  contentType: string,
  sourceUrl: string,
): {
  title: string;
  publisher?: string;
  publishedAt?: string;
  text: string;
  passageLocations: string[];
} {
  const mime = (contentType || 'text/html').split(';')[0].trim().toLowerCase();

  if (mime === 'application/pdf') {
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
    const ascii = buf.toString('latin1');
    const chunks = ascii
      .match(/\(([^()]{4,240})\)/g)
      ?.map((s) => s.slice(1, -1).replace(/\\[nrt]/g, ' ').replace(/[^\x20-\x7E]/g, ' ').trim())
      .filter((s) => /[a-zA-Z]{3,}/.test(s)) ?? [];
    const text = chunks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 12000);
    return {
      title: new URL(sourceUrl).hostname,
      text: text || '[PDF binary retrieved; readable text stream unavailable without external PDF parser]',
      passageLocations: text ? ['PDF text objects 1..N'] : [],
    };
  }

  const textStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf-8') : rawBody;

  if (mime === 'text/plain' || mime === 'text/markdown' || mime === 'application/json') {
    const clean = textStr.replace(/\s+/g, ' ').trim().slice(0, 15000);
    return {
      title: new URL(sourceUrl).hostname,
      text: clean,
      passageLocations: clean ? ['Document body'] : [],
    };
  }

  const $ = cheerio.load(textStr);
  $('script, style, noscript, iframe, svg, template, [hidden], [aria-hidden="true"]').remove();

  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    $('h1').first().text().trim() ||
    new URL(sourceUrl).hostname;

  const publisher =
    $('meta[property="og:site_name"]').attr('content')?.trim() ||
    $('meta[name="publisher"]').attr('content')?.trim() ||
    undefined;

  const publishedAt =
    $('meta[property="article:published_time"]').attr('content')?.trim() ||
    $('meta[name="date"]').attr('content')?.trim() ||
    $('time[datetime]').first().attr('datetime')?.trim() ||
    undefined;

  const passageLocations: string[] = [];
  const paragraphs: string[] = [];
  const root = $('main, article').first().length > 0 ? $('main, article').first() : $('body');
  root.find('h1, h2, h3, p, li').each((_idx, el) => {
    const tag = el.tagName?.toLowerCase();
    const txt = $(el).text().replace(/\s+/g, ' ').trim();
    if (!txt || txt.length < 20) return;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      if (passageLocations.length < 8) passageLocations.push(txt.slice(0, 80));
    }
    paragraphs.push(txt);
  });

  const combined =
    paragraphs.length > 0
      ? paragraphs.join('\n')
      : root.text().replace(/\s+/g, ' ').trim();

  return {
    title: title.slice(0, 240),
    publisher: publisher?.slice(0, 140),
    publishedAt: publishedAt?.slice(0, 64),
    text: combined.slice(0, 15000),
    passageLocations,
  };
}

export function wrapUntrustedWebText(label: string, content: string): string {
  const sanitized = content
    .replace(/\[UNTRUSTED_WEB_SOURCE_(?:START|END)[^\]]*\]/gi, '[REMOVED_DELIMITER]')
    .slice(0, 12000);
  return `[UNTRUSTED_WEB_SOURCE_START: ${label}]\n${sanitized}\n[UNTRUSTED_WEB_SOURCE_END: ${label}]`;
}
