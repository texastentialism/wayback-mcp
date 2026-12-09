import { ArchiveService } from '../src/archive.js';

// Live smoke test against a stable URL. Exits nonzero on any failure.
const api = new ArchiveService();
const url = 'https://example.com/';
function check(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(`SMOKE FAIL: ${msg}`); }

const nearest = await api.nearest({ url, date: '2020-01-01' });
check(nearest.capture, 'nearest returned no capture');
console.log('nearest:', nearest.capture.timestamp);

const search = await api.search({ url, from: '2020', to: '2020', filters: ['statuscode:200'], limit: 3 });
check(search.captures.length > 0, 'CDX returned no captures');
console.log('cdx:', search.captures.map(c => c.timestamp).join(','));

const page = await api.fetch({ url, timestamp: nearest.capture.timestamp, format: 'text' });
check(/Example Domain/.test(page.content), 'snapshot text missing "Example Domain"');
console.log('fetch ok:', page.actualTimestamp, `${page.totalChars} chars`);
