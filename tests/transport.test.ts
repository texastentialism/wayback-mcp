import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { plainFetch } from '../src/transport.js';

async function withServer(handler: http.RequestListener, run: (base: string) => Promise<void>) {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('sends only the given headers, with no browser fetch metadata', async () => {
  let seen: http.IncomingHttpHeaders = {};
  await withServer((req, res) => { seen = req.headers; res.end('ok'); }, async base => {
    const response = await plainFetch(`${base}/page`, { headers: { 'User-Agent': 'test-agent', Accept: '*/*' } });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ok');
  });
  assert.equal(seen['user-agent'], 'test-agent');
  assert.deepEqual(Object.keys(seen).filter(name => name.startsWith('sec-fetch')), []);
});

test('decodes gzip bodies and drops the wire-length headers', async () => {
  const body = zlib.gzipSync('archived page text');
  await withServer((_req, res) => {
    res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': body.length, 'Content-Type': 'text/html' });
    res.end(body);
  }, async base => {
    const response = await plainFetch(`${base}/gz`);
    assert.equal(await response.text(), 'archived page text');
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(response.headers.get('content-length'), null);
    assert.equal(response.headers.get('content-type'), 'text/html');
  });
});

test('returns redirects to the caller without following them', async () => {
  let hits = 0;
  await withServer((_req, res) => { hits++; res.writeHead(302, { Location: '/elsewhere' }); res.end(); }, async base => {
    const response = await plainFetch(`${base}/moved`);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/elsewhere');
  });
  assert.equal(hits, 1);
});

test('rejects when the request is aborted', async () => {
  await withServer(() => { /* never answers */ }, async base => {
    const controller = new AbortController();
    const pending = plainFetch(`${base}/hang`, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending);
  });
});
