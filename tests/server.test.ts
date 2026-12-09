import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ArchiveService } from '../src/archive.js';
import { createServer } from '../src/server.js';

const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

async function connect(body: string, contentType = 'application/json', url?: string) {
  const api = new ArchiveService({ get: async (u: string) => ({ body, contentType, url: url ?? u, status: 200, headers: {}, cached: false }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(api).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}
const text = (r: any) => r.content[0].text as string;

test('lists the five read-only tools', async () => {
  const client = await connect('[]');
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['wayback_diff', 'wayback_fetch', 'wayback_history', 'wayback_nearest', 'wayback_search']);
  assert.ok(tools.every(t => t.annotations?.readOnlyHint === true));
});

test('wayback_search returns recorded CDX captures', async () => {
  const client = await connect(fixture('cdx.json'));
  const r: any = await client.callTool({ name: 'wayback_search', arguments: { url: 'example.com/*', limit: 2 } });
  assert.ok(!r.isError);
  assert.equal(JSON.parse(text(r)).captures.length, 2);
});

test('wayback_nearest returns the recorded snapshot', async () => {
  const client = await connect(fixture('available.json'));
  const r: any = await client.callTool({ name: 'wayback_nearest', arguments: { url: 'https://example.com/', date: '2020-01-01' } });
  assert.equal(JSON.parse(text(r)).capture.timestamp, '20200101231047');
});

test('wayback_fetch returns text and flags untrusted content', async () => {
  const client = await connect(fixture('snapshot.html'), 'text/html', 'https://web.archive.org/web/20200101231047id_/https://example.com/');
  const r: any = await client.callTool({ name: 'wayback_fetch', arguments: { url: 'https://example.com/', timestamp: '20200101231047', format: 'text' } });
  const out = JSON.parse(text(r));
  assert.match(out.content, /Example Domain/);
  assert.equal(out.untrustedContent, true);
});

test('invalid input and upstream errors come back as isError, not crashes', async () => {
  const client = await connect('<html>nope</html>');
  const bad: any = await client.callTool({ name: 'wayback_nearest', arguments: { url: 'file:///etc/passwd', date: '2020-01-01' } });
  assert.equal(bad.isError, true);
  const up: any = await client.callTool({ name: 'wayback_search', arguments: { url: 'example.com' } });
  assert.equal(up.isError, true);
});
