import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate, gunzipSync } from 'node:zlib';
import { isBlockedAddress, isBlockedHostname } from './address.js';
import { ToolError } from './errors.js';

export const DEFAULT_USER_AGENT = 'UnisoulToolsBot (+https://www.unisoul.ai)';

/** Lower-case names; one entry per time the header was sent. */
export type HeaderMap = Readonly<Record<string, readonly string[]>>;

export interface FetchRequest {
  url: string;
  userAgent?: string;
  accept?: string;
  /** Lowers the fetcher's byte cap for this request. It never raises it. */
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface RedirectHop {
  url: string;
  status: number;
}

export interface FetchResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: HeaderMap;
  body: string;
  bytes: number;
  /** The body was longer than the byte cap and was cut there. */
  truncated: boolean;
  /** Each redirect followed: the URL that redirected and its status. */
  redirects: RedirectHop[];
}

/** Everything the tools need from the network. Pass your own to run them offline. */
export interface Fetcher {
  fetch(request: FetchRequest): Promise<FetchResponse>;
}

export type FetchErrorCode =
  | 'invalid_url'
  | 'scheme_not_allowed'
  | 'port_not_allowed'
  | 'credentials_not_allowed'
  | 'blocked_address'
  | 'dns_failed'
  | 'invalid_redirect'
  | 'too_many_redirects'
  | 'timeout'
  | 'aborted'
  | 'decode_failed'
  | 'network_error';

export class FetchError extends ToolError {
  declare readonly code: FetchErrorCode;
  /** The URL that failed, which may be a redirect target. */
  readonly url: string;
  readonly redirects: RedirectHop[];

  constructor(code: FetchErrorCode, message: string, url: string, redirects: RedirectHop[] = []) {
    super(code, message);
    this.name = 'FetchError';
    this.url = url;
    this.redirects = redirects;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Returns every address of a host name. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface TransportRequest {
  url: URL;
  /** Checked addresses. The transport must connect to one of these and never resolve again. */
  addresses: readonly ResolvedAddress[];
  headers: Readonly<Record<string, string>>;
  maxBytes: number;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: HeaderMap;
  body: Uint8Array;
  truncated: boolean;
}

/** Sends one GET and does not follow redirects. */
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export interface NodeFetcherOptions {
  userAgent?: string;
  /** Default 2 MiB, counted after decompression. */
  maxBytes?: number;
  /** Default 5. */
  maxRedirects?: number;
  /** One hop, DNS included. Default 10 seconds. */
  requestTimeoutMs?: number;
  /** The whole redirect chain. Default 20 seconds. */
  totalTimeoutMs?: number;
  resolve?: Resolver;
  transport?: Transport;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Turns user input such as `example.com/page` into a URL the fetcher accepts, or throws. */
export function parsePublicUrl(input: string, redirects: RedirectHop[] = []): URL {
  const text = input.trim();
  const fail = (code: FetchErrorCode, message: string) =>
    new FetchError(code, message, text, redirects);
  let url: URL;
  try {
    url = new URL(text.includes('://') ? text : `https://${text}`);
  } catch {
    throw fail('invalid_url', 'The URL is not valid.');
  }
  if (url.protocol !== 'https:') {
    throw fail('scheme_not_allowed', 'Only https:// URLs can be fetched.');
  }
  if (url.username || url.password) {
    throw fail('credentials_not_allowed', 'URLs with a user name or password are not allowed.');
  }
  if (url.port !== '') {
    throw fail('port_not_allowed', 'Only the standard HTTPS port (443) is allowed.');
  }
  const host = bareHost(url);
  if (isIP(host) ? isBlockedAddress(host) : isBlockedHostname(host)) {
    throw fail('blocked_address', 'The URL points to an address that is not public.');
  }
  url.hash = '';
  return url;
}

/** Host name without the brackets the URL parser keeps around IPv6 addresses. */
function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

const systemResolver: Resolver = async (hostname) => {
  const found = await dnsLookup(hostname, { all: true });
  return found.map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));
};

/** Rejects as soon as the signal fires, even when the work itself cannot be cancelled. */
function withSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * The default fetcher. HTTPS on port 443 only. Every hop is parsed, resolved and checked, and
 * the connection goes to the checked addresses, so a second DNS answer cannot redirect it to
 * a private one. Redirects are followed here, one checked hop at a time.
 */
export function createNodeFetcher(options: NodeFetcherOptions = {}): Fetcher {
  const {
    userAgent = DEFAULT_USER_AGENT,
    maxBytes = 2 * 1024 * 1024,
    maxRedirects = 5,
    requestTimeoutMs = 10_000,
    totalTimeoutMs = 20_000,
    resolve = systemResolver,
    transport = createHttpsTransport(),
  } = options;

  async function hop(url: URL, request: FetchRequest, signal: AbortSignal, seen: RedirectHop[]) {
    const host = bareHost(url);
    const family = isIP(host);
    let addresses: ResolvedAddress[];
    if (family) {
      addresses = [{ address: host, family: family === 6 ? 6 : 4 }];
    } else {
      try {
        addresses = await withSignal(resolve(host), signal);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new FetchError('dns_failed', `Could not resolve ${host}.`, url.href, seen);
      }
      if (addresses.length === 0) {
        throw new FetchError('dns_failed', `Could not resolve ${host}.`, url.href, seen);
      }
    }
    // One bad answer blocks the host. A mixed answer is what a rebinding attack looks like.
    if (addresses.some((a) => isBlockedAddress(a.address))) {
      throw new FetchError(
        'blocked_address',
        'The URL points to an address that is not public.',
        url.href,
        seen,
      );
    }
    return withSignal(
      transport({
        url,
        addresses,
        headers: {
          'user-agent': request.userAgent ?? userAgent,
          accept: request.accept ?? 'text/html,application/xhtml+xml,*/*;q=0.8',
          'accept-encoding': 'gzip, br',
        },
        maxBytes: Math.min(request.maxBytes ?? maxBytes, maxBytes),
        signal,
      }),
      signal,
    );
  }

  return {
    async fetch(request) {
      const redirects: RedirectHop[] = [];
      const total = AbortSignal.timeout(totalTimeoutMs);
      let url = parsePublicUrl(request.url);
      const firstUrl = url.href;
      for (;;) {
        const perHop = AbortSignal.timeout(requestTimeoutMs);
        const signals = [total, perHop, ...(request.signal ? [request.signal] : [])];
        let response: TransportResponse;
        try {
          response = await hop(url, request, AbortSignal.any(signals), redirects);
        } catch (error) {
          if (request.signal?.aborted) {
            throw new FetchError('aborted', 'The request was cancelled.', url.href, redirects);
          }
          if (total.aborted || perHop.aborted) {
            throw new FetchError('timeout', 'The request timed out.', url.href, redirects);
          }
          if (error instanceof FetchError) throw error;
          const cause = (error as NodeJS.ErrnoException | undefined)?.code;
          const suffix = typeof cause === 'string' ? ` (${cause})` : '';
          throw new FetchError(
            'network_error',
            `The request failed${suffix}.`,
            url.href,
            redirects,
          );
        }
        const location = response.headers['location']?.[0];
        if (REDIRECT_STATUSES.has(response.status) && location !== undefined) {
          redirects.push({ url: url.href, status: response.status });
          if (redirects.length > maxRedirects) {
            throw new FetchError(
              'too_many_redirects',
              `More than ${maxRedirects} redirects.`,
              url.href,
              redirects,
            );
          }
          let next: string;
          try {
            next = new URL(location, url).href;
          } catch {
            throw new FetchError(
              'invalid_redirect',
              'The redirect target is not a valid URL.',
              url.href,
              redirects,
            );
          }
          url = parsePublicUrl(next, redirects);
          continue;
        }
        return {
          url: firstUrl,
          finalUrl: url.href,
          status: response.status,
          headers: response.headers,
          body: decodeText(response.body, response.headers['content-type']?.[0]),
          bytes: response.body.byteLength,
          truncated: response.truncated,
          redirects,
        };
      }
    },
  };
}

/** Decodes by byte order mark, then the header's charset, then an early `<meta charset>`. */
function decodeText(body: Uint8Array, contentType: string | undefined): string {
  let label = /charset\s*=\s*"?([\w-]+)/i.exec(contentType ?? '')?.[1];
  if (!label) {
    const head = new TextDecoder('latin1').decode(body.subarray(0, 1024));
    label = /<meta[^<>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  }
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) label = 'utf-8';
  try {
    return new TextDecoder(label ?? 'utf-8').decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

type RequestFn = (
  options: RequestOptions,
  onResponse: (r: IncomingMessage) => void,
) => ClientRequest;

/** `node:https` transport pinned to the checked addresses. `request` is replaceable for tests. */
export function createHttpsTransport(request: RequestFn = httpsRequest): Transport {
  return ({ url, addresses, headers, maxBytes, signal }) =>
    new Promise((resolve, reject) => {
      const first = addresses[0];
      if (!first) {
        reject(new Error('No address to connect to.'));
        return;
      }
      const req = request(
        {
          protocol: url.protocol,
          hostname: bareHost(url),
          port: 443,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers,
          signal,
          // A new connection each time: a pooled one may have been checked for another request.
          agent: false,
          // This replaces DNS. The host name still sets the Host header, SNI and certificate check.
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, [...addresses]);
            else callback(null, first.address, first.family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const head: Record<string, string[]> = {};
          for (const [name, values] of Object.entries(res.headersDistinct)) {
            if (values) head[name] = values;
          }
          const done = (body: Uint8Array, truncated: boolean) => {
            resolve({ status, headers: head, body, truncated });
            req.destroy();
          };
          if (REDIRECT_STATUSES.has(status) && head['location']) {
            done(new Uint8Array(), false);
            return;
          }
          readBody(res, head['content-encoding']?.join(','), maxBytes).then(
            ({ body, truncated }) => done(body, truncated),
            (error: unknown) => {
              reject(error as Error);
              req.destroy();
            },
          );
        },
      );
      req.on('error', reject);
      req.end();
    });
}

async function readBody(
  res: IncomingMessage,
  encoding: string | undefined,
  maxBytes: number,
): Promise<{ body: Uint8Array; truncated: boolean }> {
  const name = encoding?.trim().toLowerCase() ?? '';
  let stream: Readable = res;
  if (name === 'gzip' || name === 'x-gzip') stream = res.pipe(createGunzip());
  else if (name === 'br') stream = res.pipe(createBrotliDecompress());
  else if (name === 'deflate') stream = res.pipe(createInflate());
  else if (name !== '' && name !== 'identity') {
    throw new FetchError('decode_failed', 'The response uses an unsupported encoding.', '');
  }
  // pipe() does not forward errors, so a dropped connection would otherwise look like a hang.
  if (stream !== res) res.on('error', (error) => stream.destroy(error));
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    if (size + chunk.length > maxBytes) {
      chunks.push(chunk.subarray(0, maxBytes - size));
      truncated = true;
      break;
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  const body = Buffer.concat(chunks);
  // A .xml.gz sitemap is gzip content rather than gzip encoding.
  if (!truncated && body[0] === 0x1f && body[1] === 0x8b) {
    try {
      return { body: gunzipSync(body, { maxOutputLength: maxBytes }), truncated };
    } catch {
      return { body, truncated };
    }
  }
  return { body, truncated };
}
