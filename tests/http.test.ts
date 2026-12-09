import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArchiveHttpClient } from '../src/http.js';

const cdx = 'https://web.archive.org/cdx/search/cdx?url=example.com&output=json';
const available = 'https://archive.org/wayback/available?url=example.com';
const asFetch = (f: (input: string, init?: RequestInit) => Promise<Response>) => f as typeof fetch;

function clock() {
  let time = 100_000;
  const sleeps: number[] = [];
  return { now: () => time, advance: (ms: number) => { time += ms; }, sleeps,
    sleep: async (ms: number) => { sleeps.push(ms); time += ms; } };
}

test('returns response metadata and protects cached values from caller mutations', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ fetch: asFetch(async () => {
    calls++;
    return new Response('[["timestamp"]]', { headers: { 'content-type': 'application/json', 'x-test': 'original' } });
  }), minIntervalMs: 0 });
  const first = await client.get(cdx);
  assert.equal(first.body, '[["timestamp"]]');
  assert.equal(first.status, 200);
  assert.equal(first.url, cdx);
  assert.equal(first.cached, false);
  first.headers['x-test'] = 'mutated';
  const second = await client.get(cdx);
  assert.equal(second.cached, true);
  assert.equal(second.contentType, 'application/json');
  assert.equal(second.headers['x-test'], 'original');
  assert.equal(calls, 1);
});

test('rejects unsafe hosts, protocols, credentials, ports, and archive endpoints before fetching', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ fetch: asFetch(async () => { calls++; return new Response('bad'); }) });
  for (const url of ['http://web.archive.org/web/20200101/https://example.com', 'https://example.com/',
    'https://web.archive.org.evil.test/web/x', 'https://user:pass@web.archive.org/web/x',
    'https://web.archive.org:8443/web/x', 'https://web.archive.org:443/web/x',
    'https://archive.org/download/x', 'https://web.archive.org/save/https://example.com',
    'https://web.archive.org/web/../save/x', 'file:///etc/passwd']) {
    await assert.rejects(client.get(url), /allowed|Invalid|HTTPS|port|credential/i);
  }
  assert.equal(calls, 0);
});

test('serializes and spaces independent requests and deduplicates concurrent identical requests', async () => {
  const time = clock();
  const starts: number[] = [];
  let active = 0;
  let peak = 0;
  const client = new ArchiveHttpClient({ ...time, minIntervalMs: 1000, fetch: asFetch(async () => {
    starts.push(time.now()); active++; peak = Math.max(peak, active);
    await Promise.resolve(); active--;
    return new Response('ok');
  }) });
  const results = await Promise.all([client.get(cdx), client.get(cdx), client.get(available)]);
  assert.equal(results.length, 3);
  assert.equal(starts.length, 2);
  assert.equal(starts[1]! - starts[0]!, 1000);
  assert.equal(peak, 1);
});

test('expires cached entries and evicts least recently used entries', async () => {
  const time = clock();
  let calls = 0;
  const client = new ArchiveHttpClient({ ...time, minIntervalMs: 0, maxCacheEntries: 2, cacheTtlMs: 100,
    fetch: asFetch(async () => new Response(String(++calls))) });
  assert.equal((await client.get(cdx)).body, '1');
  await client.get(available);
  await client.get(cdx); // Touch first entry; the availability entry must be evicted.
  await client.get(cdx + '&limit=2');
  assert.equal((await client.get(cdx)).body, '1');
  assert.equal((await client.get(available)).body, '4');
  time.advance(101);
  assert.equal((await client.get(available)).body, '5');
});

test('honors numeric Retry-After and rate limits retry attempts', async () => {
  const time = clock();
  let calls = 0;
  const starts: number[] = [];
  const client = new ArchiveHttpClient({ ...time, random: () => 0, fetch: asFetch(async () => {
    starts.push(time.now());
    return ++calls === 1 ? new Response('busy', { status: 429, headers: { 'retry-after': '3' } }) : new Response('ok');
  }) });
  assert.equal((await client.get(cdx)).body, 'ok');
  assert.ok(starts[1]! - starts[0]! >= 3000);
});

test('honors HTTP-date Retry-After', async () => {
  const time = clock();
  let calls = 0;
  const client = new ArchiveHttpClient({ ...time, random: () => 0, fetch: asFetch(async () =>
    ++calls === 1 ? new Response('busy', { status: 503, headers: { 'retry-after': new Date(105_000).toUTCString() } }) : new Response('ok')) });
  await client.get(cdx);
  assert.ok(time.now() >= 105_000);
});

test('does not retry sooner than an excessive Retry-After and keeps the queue usable', async () => {
  const time = clock();
  let calls = 0;
  const client = new ArchiveHttpClient({ ...time, fetch: asFetch(async () =>
    ++calls === 1 ? new Response('busy', { status: 429, headers: { 'retry-after': '3600' } }) : new Response('ok')) });
  await assert.rejects(client.get(cdx), /retry|Retry|429/);
  assert.equal(calls, 1);
  // A later URL must also respect the server's cooldown, not bypass it.
  await assert.rejects(client.get(available), /retry|Retry|cooldown|429/);
  assert.equal(calls, 1);
  time.advance(3_600_001);
  assert.equal((await client.get(available)).body, 'ok');
});

test('bounds retries, never caches failures, and recovers after a failed operation', async () => {
  const time = clock();
  let calls = 0;
  const client = new ArchiveHttpClient({ ...time, random: () => 0, maxRetries: 2,
    fetch: asFetch(async () => ++calls <= 3 ? new Response('upstream private detail', { status: 502 }) : new Response('recovered')) });
  await assert.rejects(client.get(cdx), error => {
    assert.match(String(error), /502/);
    assert.doesNotMatch(String(error), /private detail/);
    return true;
  });
  assert.equal(calls, 3);
  assert.equal((await client.get(cdx)).body, 'recovered');
});

test('does not retry permanent HTTP failures', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, fetch: asFetch(async () => { calls++; return new Response('gone', { status: 404 }); }) });
  await assert.rejects(client.get(cdx), /404/);
  assert.equal(calls, 1);
});

test('retries a network failure without leaking the underlying error', async () => {
  const time = clock();
  let calls = 0;
  const client = new ArchiveHttpClient({ ...time, random: () => 0, fetch: asFetch(async () => {
    if (++calls === 1) throw new TypeError('internal details');
    return new Response('ok');
  }) });
  assert.equal((await client.get(cdx)).body, 'ok');
  assert.equal(calls, 2);
});

test('follows only safe archive redirects with manual fetch mode and spaces each hop', async () => {
  const time = clock();
  const urls: string[] = [];
  const modes: unknown[] = [];
  const client = new ArchiveHttpClient({ ...time, fetch: asFetch(async (url, init) => {
    urls.push(url); modes.push(init?.redirect);
    return urls.length === 1 ? new Response(null, { status: 302, headers: { location: '/web/20200101000000id_/https://example.com/' } }) : new Response('archive');
  }) });
  const result = await client.get('https://web.archive.org/web/20190101000000id_/https://example.com/');
  assert.equal(result.url, 'https://web.archive.org/web/20200101000000id_/https://example.com/');
  assert.deepEqual(modes, ['manual', 'manual']);
  assert.ok(time.sleeps.reduce((a, b) => a + b, 0) >= 1000);
});

test('rejects redirects to the live web without making that request', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, fetch: asFetch(async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'https://example.com/' } });
  }) });
  await assert.rejects(client.get(cdx), /allowed|redirect/i);
  assert.equal(calls, 1);
});

test('rejects explicit ports in protocol-relative redirect locations', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, fetch: asFetch(async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: '//web.archive.org:443/web/20200101000000id_/https://example.com/' } });
  }) });
  await assert.rejects(client.get(cdx), /ports/i);
  assert.equal(calls, 1);
});

test('retains a server cooldown after retry exhaustion', async () => {
  const time = clock();
  let calls = 0;
  const starts: number[] = [];
  const client = new ArchiveHttpClient({ ...time, maxRetries: 0, fetch: asFetch(async () => {
    starts.push(time.now());
    return ++calls === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '20' } }) : new Response('ok');
  }) });
  await assert.rejects(client.get(cdx), /429/);
  await client.get(available);
  assert.ok(starts[1]! - starts[0]! >= 20_000);
});

test('aborts a request that never returns headers', async () => {
  let signal: AbortSignal | undefined;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, timeoutMs: 15, maxRetries: 0, fetch: asFetch(async (_url, init) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>(() => {});
  }) });
  await assert.rejects(client.get(cdx), /timed out/i);
  assert.equal(signal?.aborted, true);
});

test('decodes declared legacy charsets without executing or fetching body content', async () => {
  const client = new ArchiveHttpClient({ minIntervalMs: 0, fetch: asFetch(async () => new Response(
    new Uint8Array([99, 97, 102, 233]), { headers: { 'content-type': 'text/plain; charset=iso-8859-1' } }
  )) });
  assert.equal((await client.get(cdx)).body, 'café');
});

test('limits redirect loops', async () => {
  let calls = 0;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, fetch: asFetch(async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: cdx } });
  }) });
  await assert.rejects(client.get(cdx), /redirect/i);
  assert.equal(calls, 6);
});

test('bounds streamed response bytes even without Content-Length', async () => {
  const client = new ArchiveHttpClient({ minIntervalMs: 0, maxBodyBytes: 5, fetch: asFetch(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('hello')); controller.enqueue(new TextEncoder().encode('!')); controller.close(); }
  }))) });
  await assert.rejects(client.get(cdx), /size|large|bytes/i);
});

test('times out while streaming the body, not just while waiting for headers', async () => {
  const client = new ArchiveHttpClient({ minIntervalMs: 0, timeoutMs: 15, maxRetries: 0,
    fetch: asFetch(async () => new Response(new ReadableStream({ start() {} }))) });
  await assert.rejects(client.get(cdx), /timed out|timeout/i);
});

test('rejects invalid bounds and permits disabling the cache', async () => {
  for (const options of [{ minIntervalMs: -1 }, { maxRetries: 100 }, { maxBodyBytes: 0 }, { timeoutMs: NaN }]) {
    assert.throws(() => new ArchiveHttpClient(options), /Invalid/i);
  }
  let calls = 0;
  const client = new ArchiveHttpClient({ minIntervalMs: 0, maxCacheEntries: 0, fetch: asFetch(async () => new Response(String(++calls))) });
  await client.get(cdx);
  assert.equal((await client.get(cdx)).body, '2');
});
