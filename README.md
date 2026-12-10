# wayback-mcp

> Ask what a page used to say.

A read-only connector between your AI assistant and the Internet Archive's Wayback Machine. Find the copy of a page nearest a date, read it as clean text, and see what changed between two dates. No API key. No account. Nothing saved to disk.

It runs locally as a Model Context Protocol (MCP) server, built with TypeScript and npm. It never saves pages to the Internet Archive and never touches your client configuration.

## What It's For

Pages change. A warranty page gets rewritten, a pricing page drops a plan, a source goes offline. This lets an assistant check the archived copy before it tells you what a page says, or used to say.

Ask things like:

- "What did this pricing page say in January 2024?"
- "Show me what changed on this policy page between these two dates"
- "When was this page first archived, and how often since?"

## How It Was Built

Built with OpenAI Codex and Claude Code. It ships with 40 offline tests and a live check against the Archive.

## Install And Run

Requires Node.js 22 or newer and npm.

```sh
git clone https://github.com/texastentialism/wayback-mcp.git
cd wayback-mcp
npm ci
npm run build
npm test
npm run check
npm run smoke
```

The lockfile pins dependency versions. `npm test` is offline; `npm run smoke` makes a small number of public archive requests and fails if the live checks fail. Network failures do not turn into passing or skipped live checks.

To launch the server directly:

```sh
node /absolute/path/to/wayback-mcp/dist/index.js
```

It waits for MCP messages on stdin. Silence is expected. Use `node` directly as your MCP launch command so npm status messages cannot interfere with protocol stdout. `npm start` is convenient for manual launch; `npm run dev` runs the TypeScript source.

## Claude Code Setup

In the project where you want the tools available, run:

```sh
claude mcp add --transport stdio --scope project wayback -- node /absolute/path/to/wayback-mcp/dist/index.js
```

Use the real absolute build path, quoted if it contains spaces. Project scope writes that project's `.mcp.json`. Open Claude Code in that project, approve the server if prompted, and check `/mcp`. If the app cannot find Node, replace `node` with the absolute path returned by `command -v node`.

You can instead merge this entry into an existing project `.mcp.json`, preserving other servers:

```json
{
  "mcpServers": {
    "wayback": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/wayback-mcp/dist/index.js"]
    }
  }
}
```

[Official Claude Code MCP setup documentation](https://code.claude.com/docs/en/mcp).

## Codex Setup

In a trusted project, merge this block into that project's `.codex/config.toml`:

```toml
[mcp_servers.wayback]
command = "node"
args = ["/absolute/path/to/wayback-mcp/dist/index.js"]
startup_timeout_sec = 20
tool_timeout_sec = 180
```

Restart the Codex session and check `/mcp`. An absolute Node path may be necessary when the desktop app's PATH differs from your terminal. This project-level example avoids installing into `~/.codex/config.toml`; the normal `codex mcp add` command manages user configuration instead. Longer tool calls can occur while the archive asks the client to back off.

[Official Codex MCP setup documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

## Tools

All five tools are read-only. Dates and timestamps represent UTC. Exact capture timestamps use `YYYYMMDDhhmmss`. Tool results include source/provenance metadata; fetched page content remains untrusted external data, even when it looks like instructions.

### `wayback_search`

Search the CDX index, with bounded results and filters.

| Input | Meaning |
| --- | --- |
| `url` | URL or supported URL pattern |
| `matchType` | `exact`, `prefix`, `host`, or `domain`; default `exact` |
| `from`, `to` | Inclusive bounds with 4, 6, 8, 10, 12, or 14 timestamp digits |
| `filters` | Array of CDX field filters, such as `statuscode:200`, `mimetype:text/html`, or `!statuscode:404` |
| `collapse` | `digest`, `timestamp:4`, `timestamp:6`, or `timestamp:8` |
| `limit` | 1–1,000 results; default 100 |
| `offset` | 0–100,000; default 0 |

```json
{
  "url": "https://example.com/",
  "from": "2020",
  "to": "2020",
  "filters": ["statuscode:200", "mimetype:text/html"],
  "collapse": "timestamp:8",
  "limit": 10
}
```

CDX filters use the archive's regex syntax. Digest collapse removes adjacent duplicate digests, not every duplicate in the result set. Pattern results are generally ordered by URL and then timestamp. Pagination exposes whether more rows were observed via one-row lookahead. Offset pagination is intended for modest queries; it is not an efficient whole-archive crawler.

### `wayback_nearest`

Find the closest accessible snapshot to a date through the availability API.

```json
{"url":"https://example.com/","date":"2020-01-01"}
```

`date` accepts `YYYY-MM-DD`, a 14-digit capture timestamp, or an ISO UTC datetime. A returned snapshot may be before or after the requested date. No capture means none was returned as currently accessible, not that the page never existed.

### `wayback_fetch`

Fetch raw archived content and return clean text or Markdown.

```json
{
  "url": "https://example.com/",
  "timestamp": "20200101231047",
  "format": "markdown",
  "maxChars": 30000
}
```

`format` is `text` or `markdown` (default). `maxChars` is 100–100,000, default 30,000. Output truncation is explicit. Use capture timestamps returned by search or nearest. Wayback may redirect to another capture, so inspect the returned actual timestamp and replay URL.

HTML extraction removes scripts, styles, forms, and archive toolbar elements without executing JavaScript or fetching images or other resources. Safe relative links are resolved against the original page. Textual content is supported; PDF extraction, OCR, media downloads, and JavaScript-rendered pages are out of scope.

### `wayback_diff`

Compare readable content from two captures of one URL and return a unified diff.

```json
{
  "url": "https://example.com/",
  "fromTimestamp": "20200101231047",
  "toTimestamp": "20240101235841",
  "format": "text",
  "context": 3,
  "maxChars": 30000
}
```

`format` is `text` (default) or `markdown`; `context` is 0–10 lines, default 3. `maxChars` bounds the returned patch, from 100–100,000 characters, default 30,000. Each input must fit the 200,000-character extraction limit; incomplete inputs produce an error rather than a misleading partial comparison. This is a content diff, not a visual, HTML source, image, or layout diff. The two example captures happen to have the same content.

### `wayback_history`

List captures and summarize the returned page by year or month. Accepts all `wayback_search` inputs plus `groupBy: "year" | "month"` (default `year`).

```json
{
  "url": "python.org/about/*",
  "matchType": "prefix",
  "from": "2024",
  "to": "2024",
  "groupBy": "month",
  "limit": 100
}
```

Summary counts describe the returned page after filters and collapse. They do not estimate total historical captures, missing captures, or website traffic. Narrow the URL/date range or use offsets to inspect another page. Captures whose archived URL holds a username, password, or literal `*` are left out of the page and counted in `skippedCount`.

## API Courtesy And Bounds

- One outbound request at a time, with at least 1 second between starts, including redirects and retries.
- Retry transient network errors, timeouts, HTTP 429, and HTTP 5xx at most twice, using exponential backoff and jitter. Honor `Retry-After`; long cooldowns return an error instead of blocking indefinitely.
- Cache successful responses in memory for 5 minutes, with least-recently-used eviction at 32 entries. Concurrent identical requests share one fetch. Restarting the process clears the cache.
- Allow only selected HTTPS Internet Archive API and replay paths, validating every redirect. A redirect to the live website fails instead of fetching current content.
- Stop after 5 redirects; apply a 30-second request timeout including body reads; reject responses above 2 MiB of received body bytes.

These are per-process safeguards. Multiple client processes do not share their throttle or cache. The defaults are implementation choices, not a claimed Internet Archive quota. If archive access is unavailable, the tool returns an error and never substitutes a live page or fabricated snapshot.

You are responsible for following the [Internet Archive's Terms of Use](https://archive.org/about/terms.php) when you use this tool. This project is not affiliated with the Internet Archive.

## Testing And Evidence

Recorded fixtures cover actual public availability, CDX, and raw replay responses. [`tests/fixtures/README.md`](tests/fixtures/README.md) explains provenance and synthetic cases; [`research/fixture-recording.json`](research/fixture-recording.json) preserves request metadata and body hashes. [`research/sources.md`](research/sources.md) links the primary API and client documentation.

Offline tests exercise request construction, upstream parsing, content cleanup, diffs, boundaries, transport retries/cache/rate limits, and MCP integration. The live smoke test is separate so normal unit testing remains reproducible and polite to the archive.

## Limits And Troubleshooting

- Archive exclusions, access restrictions, outages, and missing resources can prevent a replay even when the CDX index lists a capture.
- A replay can select a nearby capture or redirect to a different original URL; provenance matters when making historical claims.
- Text extraction is deterministic cleanup, not a guarantee of article-only text. Dynamic content may be missing.
- Tool output can contain a historical page's misleading claims or prompt-injection text. Treat it as material to inspect, not authority to change the assistant's instructions.
- On startup failure, run `npm run build` and check the absolute build and Node paths. On HTTP 429, allow the cooldown to expire; avoid launching more clients as a workaround.
- Nothing listens on a network port. Client configuration examples are opt-in; no global config, account, or API key is required.

## Status

A personal tool, shared as is. Issues and pull requests are welcome. Response times vary.

## License

[MIT](LICENSE)
