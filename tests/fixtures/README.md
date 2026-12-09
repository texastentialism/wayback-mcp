# Fixture Provenance

The JSON and HTML files in this directory were recorded from public Internet Archive endpoints on 2026-11-10. They are unedited response bodies. Exact request URLs, timestamps, response metadata, and SHA-256 hashes live in [`../../research/fixture-recording.json`](../../research/fixture-recording.json).

| File | Purpose |
| --- | --- |
| `cdx.json` | Three successful HTML capture rows for `example.com` in 2020, with six selected CDX columns |
| `available.json` | Nearest availability response for 2020-01-01 |
| `available-2024.json` | Nearest availability response for 2024-01-01 |
| `snapshot.html` | Raw `id_` replay body for the 2020 availability result |
| `snapshot-2024.html` | Raw `id_` replay body for the 2024 availability result |

Tests may construct malformed responses or modify a fixture in memory to exercise error and diff paths. Those generated inputs are synthetic test cases, not additional archive recordings. The two real HTML captures may have identical visible text; a meaningful changed-content test therefore needs an explicitly synthetic edit.
