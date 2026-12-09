# wayback-mcp Design

Design decisions for the first version (November 2026).

A local TypeScript/npm stdio MCP process exposes five read-only Internet Archive operations. No credentials, accounts, persistence, or global installation. The SDK handles protocol framing; stdout is reserved for MCP. The implementation uses the supported SDK 1.x interface with pinned lockfile dependencies.

- HTTP transport: a plain `node:https` GET (Node's built-in fetch adds `Sec-Fetch-Mode: cors`, which the replay endpoint answers with HTTP 429), archive-host/path allowlist, validated manual redirects, serial queue, one request per second, finite retries honoring Retry-After, whole-response timeout, byte limit, TTL/LRU memory cache, in-flight deduplication.
- Archive service: bounded CDX JSON searches with filters, offset and one-row lookahead; availability API nearest capture; raw `id_` replay extraction; unified text/Markdown diff; history summary over a clearly labeled page.
- Content: inert HTML parsing with linkedom; remove scripts/styles/forms/Wayback chrome; resolve safe relative links against the original URL; Turndown for Markdown. No JavaScript execution or subresource requests. Plain text requires a textual MIME type; PDF/OCR and dynamic rendering are out of scope.
- Provenance: preserve requested and returned capture timestamps and source URLs. No claim that an arbitrary requested replay timestamp exists exactly. Report truncation. A diff refuses incomplete input and bounds output.
- Validation: Zod tool schemas plus upstream-shape checks. Treat retrieved page content as untrusted data.
- Tests: offline fixtures, transport failure paths and boundaries, service extraction/diff cases, real SDK client/server calls, stdio process handshake; a separate opt-in live smoke command exits nonzero on upstream failure.

Assumptions: memory cache is enough for a local tool; per-process throttling does not coordinate separate MCP clients; history is paged rather than an unbounded crawl.
