import { plainFetch } from './transport.js';

export interface HttpResult {
  body: string;
  url: string;
  status: number;
  contentType: string;
  headers: Record<string, string>;
  cached: boolean;
}

export interface HttpOptions {
  fetch?: typeof globalThis.fetch;
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  maxBodyBytes?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export class ArchiveHttpClient {
  private readonly options: Required<HttpOptions>;
  private readonly cache = new Map<string, { expires: number; value: HttpResult }>();
  private readonly pending = new Map<string, Promise<HttpResult>>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastStart = -Infinity;
  private cooldownUntil = 0;

  constructor(options: HttpOptions = {}) {
    this.options = {
      fetch: plainFetch,
      minIntervalMs: 1000,
      timeoutMs: 30_000,
      maxRetries: 2,
      cacheTtlMs: 300_000,
      maxCacheEntries: 32,
      maxBodyBytes: 2 * 1024 * 1024,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      now: Date.now,
      random: Math.random,
      ...options,
    };
    for (const key of ['minIntervalMs', 'timeoutMs', 'maxRetries', 'cacheTtlMs', 'maxCacheEntries', 'maxBodyBytes'] as const) {
      const value = this.options[key];
      const min = key === 'timeoutMs' || key === 'maxBodyBytes' ? 1 : 0;
      if (!Number.isSafeInteger(value) || value < min || (key === 'maxRetries' && value > 5)) {
        throw new Error(`Invalid ${key}`);
      }
    }
  }

  async get(url: string): Promise<HttpResult> {
    const key = allowedUrl(url);
    const entry = this.cache.get(key);
    if (entry && entry.expires > this.options.now()) {
      this.cache.delete(key);
      this.cache.set(key, entry);
      return copyResult(entry.value, true);
    }
    this.cache.delete(key);
    const inflight = this.pending.get(key);
    if (inflight) return copyResult(await inflight, false);

    const job = this.queue.then(async () => {
      const result = await this.withRetries(key);
      if (this.options.maxCacheEntries > 0 && this.options.cacheTtlMs > 0) {
        this.cache.set(key, { expires: this.options.now() + this.options.cacheTtlMs, value: result });
        while (this.cache.size > this.options.maxCacheEntries) {
          this.cache.delete(this.cache.keys().next().value!);
        }
      }
      return result;
    });
    this.pending.set(key, job);
    this.queue = job.catch(() => undefined);
    try {
      return copyResult(await job, false);
    } finally {
      this.pending.delete(key);
    }
  }

  private async withRetries(url: string): Promise<HttpResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.followRedirects(url);
      } catch (error) {
        const failure = error instanceof ArchiveHttpError ? error : new ArchiveHttpError('Internet Archive network request failed', true);
        if (!failure.retryable || attempt >= this.options.maxRetries) throw failure;
        const retryAfter = Math.max(0, this.cooldownUntil - this.options.now());
        if (retryAfter > 120_000) throw failure;
        const backoff = Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(this.options.random() * 250);
        await this.options.sleep(Math.max(backoff, retryAfter));
      }
    }
  }

  private async followRedirects(startUrl: string): Promise<HttpResult> {
    let url = startUrl;
    for (let hop = 0; hop <= 5; hop++) {
      const remaining = this.cooldownUntil - this.options.now();
      if (remaining > 120_000) {
        throw new ArchiveHttpError(`Internet Archive cooldown active; retry after ${Math.ceil(remaining / 1000)} seconds`);
      }
      const delay = Math.max(remaining, this.lastStart + this.options.minIntervalMs - this.options.now(), 0);
      if (delay > 0) await this.options.sleep(delay);
      this.lastStart = this.options.now();
      const response = await this.request(url);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (hop === 5) throw new ArchiveHttpError('Internet Archive redirect limit exceeded');
        const location = response.headers.location;
        if (!location) throw new ArchiveHttpError('Internet Archive redirect is missing Location');
        let target: string;
        try { target = new URL(location, url).href; } catch { throw new ArchiveHttpError('Invalid Internet Archive redirect'); }
        // Explicit ports disappear when URL() canonicalizes :443, so validate the raw absolute Location too.
        if (/^https?:\/\//i.test(location)) allowedUrl(location);
        if (location.startsWith('//')) allowedUrl(`https:${location}`);
        url = allowedUrl(target);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        const retryable = response.status === 429 || response.status >= 500;
        if (retryable) {
          const retryAfter = parseRetryAfter(response.headers['retry-after'], this.options.now());
          if (retryAfter !== undefined) this.cooldownUntil = Math.max(this.cooldownUntil, this.options.now() + retryAfter);
        }
        throw new ArchiveHttpError(`Internet Archive returned HTTP ${response.status}`, retryable);
      }
      return response;
    }
    throw new ArchiveHttpError('Internet Archive redirect limit exceeded');
  }

  private async request(url: string): Promise<HttpResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ArchiveHttpError('Internet Archive request timed out', true));
        controller.abort();
      }, this.options.timeoutMs);
    });
    const operation = async (): Promise<HttpResult> => {
      const response = await this.options.fetch(url, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { 'User-Agent': 'wayback-mcp/0.1 (read-only local MCP client; +https://github.com/texastentialism/wayback-mcp)', Accept: '*/*' },
      });
      const headers = Object.fromEntries(response.headers.entries());
      // Redirect and error bodies are not useful and must not delay a retry or leak upstream details.
      if (response.status < 200 || response.status >= 300) {
        void response.body?.cancel().catch(() => undefined);
        return { body: '', url, status: response.status, contentType: headers['content-type'] ?? '', headers, cached: false };
      }
      const declaredLength = Number(headers['content-length']);
      if (declaredLength > this.options.maxBodyBytes) {
        void response.body?.cancel().catch(() => undefined);
        throw new ArchiveHttpError('Internet Archive response exceeds the maximum size in bytes');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body?.getReader();
      if (reader) {
        const cancel = () => { void reader.cancel().catch(() => undefined); };
        controller.signal.addEventListener('abort', cancel, { once: true });
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > this.options.maxBodyBytes) {
              cancel();
              throw new ArchiveHttpError('Internet Archive response exceeds the maximum size in bytes');
            }
            chunks.push(value);
          }
        } finally {
          controller.signal.removeEventListener('abort', cancel);
          reader.releaseLock();
        }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(headers['content-type'] ?? '')?.[1];
      let decoder: TextDecoder;
      try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
      return { body: decoder.decode(bytes), url, status: response.status,
        contentType: headers['content-type'] ?? '', headers, cached: false };
    };
    try { return await Promise.race([operation(), timeout]); }
    finally { clearTimeout(timer); }
  }
}

class ArchiveHttpError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'ArchiveHttpError';
    this.retryable = retryable;
  }
}

function allowedUrl(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new ArchiveHttpError('Invalid archive URL'); }
  if (url.protocol !== 'https:') throw new ArchiveHttpError('Only HTTPS archive requests are allowed');
  if (url.username || url.password) throw new ArchiveHttpError('Archive URL credentials are not allowed');
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(input)?.[1] ?? '';
  if (url.port || /:\d+$/.test(authority)) throw new ArchiveHttpError('Explicit archive URL ports are not allowed');
  const allowed = (url.hostname === 'archive.org' && url.pathname === '/wayback/available') ||
    (url.hostname === 'web.archive.org' && (url.pathname === '/cdx/search/cdx' || url.pathname.startsWith('/web/')));
  if (!allowed) throw new ArchiveHttpError('URL is outside the allowed read-only Internet Archive endpoints');
  url.hash = '';
  return url.href;
}

function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const milliseconds = Number(value) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : Number.MAX_SAFE_INTEGER;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

function copyResult(result: HttpResult, cached: boolean): HttpResult {
  return { ...result, headers: { ...result.headers }, cached };
}
