import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

// Node's built-in fetch adds `Sec-Fetch-Mode: cors` to every request, and the Wayback
// replay endpoint answers that header with HTTP 429. This GET-only transport sends
// exactly the headers it is given. It never follows redirects: the caller validates each hop.
export const plainFetch: typeof globalThis.fetch = (input, init = {}) => new Promise<Response>((resolve, reject) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const lib = url.protocol === 'http:' ? http : https;
  const headers = { ...(init.headers as Record<string, string> | undefined), 'Accept-Encoding': 'gzip, deflate, br' };
  const request = lib.request(url, { method: 'GET', headers, signal: init.signal ?? undefined }, incoming => {
    const status = incoming.statusCode ?? 0;
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const encoding = (incoming.headers['content-encoding'] ?? '').toLowerCase();
    const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
      : encoding === 'deflate' ? zlib.createInflate()
      : encoding === 'br' ? zlib.createBrotliDecompress()
      : undefined;
    let body: Readable = incoming;
    if (decoder) {
      incoming.on('error', error => decoder.destroy(error));
      body = incoming.pipe(decoder);
      // The decoded length differs from the wire length, so drop the headers that describe the wire form.
      responseHeaders.delete('content-encoding');
      responseHeaders.delete('content-length');
    }
    const hasBody = status >= 200 && status !== 204 && status !== 304;
    if (!hasBody) incoming.resume();
    try {
      resolve(new Response(hasBody ? Readable.toWeb(body) as ReadableStream<Uint8Array> : null, { status, headers: responseHeaders }));
    } catch (error) {
      incoming.destroy();
      reject(error);
    }
  });
  request.on('error', reject);
  request.end();
});
