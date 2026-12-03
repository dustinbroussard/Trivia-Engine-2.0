# Search Providers & MCP Architecture

Trivia Engine 2.0 routes web discovery and independent verification through `SearchProviderManager` (`src/server/providers/SearchProviderManager.ts`).

## Provider Failover Priority

1. **`free-search-mcp`** (Local Streamable HTTP MCP) — zero API cost, skipped in `preview` mode.
2. **`searxng-mcp`** (Local Streamable HTTP MCP) — zero API cost, skipped in `preview` mode.
3. **`exa-mcp`** (Hosted Remote MCP at `https://mcp.exa.ai/mcp`) — free hosted MCP (`web_search_exa`, `web_fetch_exa`).
4. **`tavily`** (REST Fallback) — optional free-tier fallback capped at `1,000` credits/month locally.

## Independent Corroboration Rules

- `free-search-mcp` and `searxng-mcp` share overlapping metasearch backends (`local-metasearch` corroboration group). Two copies of the same result from those two providers count as **1** independent group, not 2.
- Stage 2 verification queries up to **2** distinct provider groups when available and retrieves primary/secondary webpage text directly via SSRF-safe HTTP/HTTPS fetching (`src/server/providers/directFetcher.ts`).

## Security & Caching Guards

- **SSRF Blocking (`src/server/security.ts`)**: Direct page fetches reject private IPv4/IPv6 ranges, link-local metadata IPs (`169.254.169.254`), `.local`/`.internal` suffixes, and DNS resolutions pointing to private space.
- **MCP Tool Filtering (`src/server/providers/mcpHelper.ts`)**: `exec`, `shell`, `bash`, and `run_command` tools are stripped before any tool list is surfaced.
- **Untrusted Content Wrapping**: Retrieved web text is stripped of spoofing tags and delimited inside `[UNTRUSTED_WEB_SOURCE_START: ...]` / `[UNTRUSTED_WEB_SOURCE_END: ...]` markers.
- **SQLite Cache & Quotas (`./data/search-cache.sqlite`)**: Stores search results (`SEARCH_CACHE_TTL_MINUTES=60`), extracted page bodies (`PAGE_CACHE_TTL_HOURS=24`), provider request/error counts, and Tavily monthly credit totals.
- **Cooldown & Circuit Breakers**: HTTP 429 triggers provider cooldown honoring `Retry-After`; 3 consecutive failures open a 120-second circuit breaker without automatic paid fallback.
