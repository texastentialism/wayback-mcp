# Source Notes

Researched 2026-11-10. These are sourced findings; implementation decisions are identified separately in `../DESIGN.md`.

## Internet Archive

- [Official CDX API documentation](https://github.com/internetarchive/wayback/blob/master/wayback-cdx-server/README.md): CDX supports exact, prefix, host, and domain matches, JSON column headers, selected fields, inclusive date bounds, repeated field regex filters, and adjacent-row collapsing. Positive limits return the first records. Offset pagination rescans prior records, so it is unsuitable for very large crawls. A resumption key is another pagination option, but this prototype exposes bounded offsets instead. Digest collapse does not guarantee global deduplication. For a pattern, ordering is generally URL then timestamp, not one global chronology.
- [Official Wayback API documentation](https://archive.org/help/wayback_api.php): the availability endpoint returns one closest accessible snapshot to a supplied timestamp. An empty `archived_snapshots` object means no currently accessible capture was returned. It is not evidence that the page never existed or was never archived. Missing timestamp asks for the latest available capture.
- [Internet Archive replay configuration](https://github.com/internetarchive/wayback/blob/master/wayback-webapp/src/main/webapp/WEB-INF/ArchivalUrlReplay.xml): `IdentityRequestSelector` handles the `id_` modifier and selects a transparent identity renderer. The same configuration has a closest-result redirect selector. Consequently, preserve the actual replay timestamp and final URL instead of claiming the requested timestamp necessarily exists.

No authoritative fixed public request-per-second allowance was found in those sources. The server's spacing and backoff are conservative defaults chosen for this project, not an Internet Archive service guarantee.

## MCP And Client Setup

- [Official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk): current upstream documentation identifies separate v2 server/client packages and retains the v1 SDK maintenance branch. This prototype intentionally uses the `@modelcontextprotocol/sdk` 1.x API, with the exact installation locked in `package-lock.json`.
- [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp): local stdio commands follow `--`; project scope uses `.mcp.json` and is distinct from the CLI's default local scope, which writes under the user's home. The README uses explicit project scope.
- [Official Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli): stdio servers can be declared in a trusted project's `.codex/config.toml` under `mcp_servers`. `codex mcp add` ordinarily manages the user configuration; the README uses project configuration instead. `codex mcp add --help` confirms the `-- <COMMAND>...` syntax.

## Recorded Evidence

`fixture-recording.json` records request URLs, UTC collection times, final URLs, content types, body sizes, and SHA-256 hashes for successful live recordings. The corresponding fixture files contain the response bodies without editing. These are small public `example.com` captures. Fixture files are historical evidence, not an assumption that the same response will always remain available.

Live availability, CDX, and raw replay requests succeeded during collection. This establishes those endpoints worked at collection time; the separate smoke test verifies the implemented server.
