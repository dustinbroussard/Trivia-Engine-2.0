import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseRetryAfterMs, ProviderRequestError } from './types.ts';

export interface DiscoveredMcpTool {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
}

// Security safeguard: never expose arbitrary exec/shell MCP tools to models or search pipelines
const BLOCKED_MCP_TOOL_NAMES = new Set(['exec', 'shell', 'bash', 'run_command', 'execute']);

export interface McpConnectionOptions {
  endpointUrl: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export async function withMcpClient<T>(
  options: McpConnectionOptions,
  fn: (client: Client, tools: DiscoveredMcpTool[]) => Promise<T>,
): Promise<T> {
  const client = new Client({
    name: 'trivia-engine-2',
    version: '2.0.0',
  });

  const url = new URL(options.endpointUrl);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: options.headers
      ? {
          headers: options.headers,
        }
      : undefined,
  });

  const timeoutMs = options.timeoutMs ?? 20_000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new ProviderRequestError(`MCP request timed out after ${timeoutMs}ms`, { status: 504 }));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport);
        const listRes = await client.listTools();
        const safeTools = (listRes.tools ?? [])
          .filter((t) => !BLOCKED_MCP_TOOL_NAMES.has(t.name.toLowerCase()))
          .map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema as DiscoveredMcpTool['inputSchema'],
          }));
        return await fn(client, safeTools);
      })(),
      timeoutPromise,
    ]);
  } catch (err) {
    throw normalizeMcpError(err);
  } finally {
    if (timer) clearTimeout(timer);
    await transport.close().catch(() => undefined);
  }
}

export function normalizeMcpError(err: unknown): ProviderRequestError {
  if (err instanceof ProviderRequestError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const statusMatch = msg.match(/\b(429|401|402|403|404|500|502|503|504)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;
  const isRateLimit =
    status === 429 ||
    /rate\s*limit|too many requests|quota/i.test(msg);

  const retryAfterMatch = msg.match(/retry[- ]after[:\s]+(\d+)/i);
  const retryAfterMs = retryAfterMatch ? parseRetryAfterMs(retryAfterMatch[1]) : undefined;

  const isConnRefused =
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|connect/i.test(msg);

  return new ProviderRequestError(msg, {
    status,
    isRateLimit,
    retryAfterMs,
    unavailable: isConnRefused && !isRateLimit,
  });
}

export function extractMcpToolText(toolResult: unknown): string {
  if (!toolResult || typeof toolResult !== 'object') return '';
  const res = toolResult as { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
  const parts = Array.isArray(res.content)
    ? res.content
        .filter((c) => c && typeof c.text === 'string')
        .map((c) => c.text as string)
    : [];
  const text = parts.join('\n').trim();
  if (res.isError) {
    throw normalizeMcpError(new Error(text || 'MCP tool returned an error'));
  }
  return text;
}
