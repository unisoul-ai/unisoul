import { createServer, request as httpRequest, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RequestOptions } from 'node:https';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHttpsTransport,
  createNodeFetcher,
  DEFAULT_USER_AGENT,
  FetchError,
  type NodeFetcherOptions,
  type ResolvedAddress,
  type TransportRequest,
  type TransportResponse,
} from '../src/fetcher.js';

const PUBLIC: ResolvedAddress = { address: '8.8.8.8', family: 4 };
const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });

function reply(status: number, headers: Record<string, string> = {}, body = ''): TransportResponse {
  return {
    status,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [v]])),
    body: Buffer.from(body),
    truncated: false,
  };
}

/** A fetcher with a fake DNS table and fake responses, recording what reaches the transport. */
function setup(
  dns: Record<string, ResolvedAddress[]>,
  routes: Record<string, TransportResponse>,
  options: NodeFetcherOptions = {},
) {
  const sent: TransportRequest[] = [];
  const resolve = vi.fn(async (host: string) => dns[host] ?? []);
  const fetcher = createNodeFetcher({
    resolve,
    transport: async (request) => {
      sent.push(request);
      return routes[request.url.href] ?? reply(404);
    },
    ...options,
  });
  return { fetcher, sent, resolve };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error instanceof FetchError ? error.code : `unexpected: ${String(error)}`),
  );

describe('URL checks', () => {
  it.each([
    ['http://acme.example/', 'scheme_not_allowed'],
    ['ftp://acme.example/', 'scheme_not_allowed'],
    ['file:///etc/passwd', 'scheme_not_allowed'],
    ['https://acme.example:8443/', 'port_not_allowed'],
    ['https://user:pass@acme.example/', 'credentials_not_allowed'],
    ['https://user@acme.example/', 'credentials_not_allowed'],
    ['https://', 'invalid_url'],
    ['', 'invalid_url'],
    ['https://127.0.0.1/', 'blocked_address'],
    ['https://2130706433/', 'blocked_address'],
    ['https://0x7f.1/', 'blocked_address'],
    ['https://0177.0.0.1/', 'blocked_address'],
    ['https://[::1]/', 'blocked_address'],
    ['https://[::ffff:169.254.169.254]/', 'blocked_address'],
    ['https://169.254.169.254/latest/meta-data/', 'blocked_address'],
    ['https://localhost/', 'blocked_address'],
    ['https://metadata.google.internal/', 'blocked_address'],
  ])('rejects %s before any lookup (%s)', async (url, code) => {
    const { fetcher, sent, resolve } = setup({}, {});
    expect(await codeOf(fetcher.fetch({ url }))).toBe(code);
    expect(resolve).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('adds https:// when the scheme is missing, and accepts an explicit :443', async () => {
    const { fetcher } = setup(
      { 'acme.example': [PUBLIC] },
      { 'https://acme.example/a': reply(200, {}, 'hi') },
    );
    expect((await fetcher.fetch({ url: 'acme.example/a#part' })).finalUrl).toBe(
      'https://acme.example/a',
    );
    expect((await fetcher.fetch({ url: 'https://acme.example:443/a' })).status).toBe(200);
  });
});

describe('DNS checks', () => {
  it.each([
    '10.0.0.5',
    '127.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '192.168.0.1',
    '::1',
    'fd00:ec2::254',
    'fe80::1',
    '::ffff:10.0.0.1',
  ])('blocks a public name that resolves to %s', async (address) => {
    const { fetcher, sent } = setup(
      { 'evil.example': [{ address, family: address.includes(':') ? 6 : 4 }] },
      {},
    );
    expect(await codeOf(fetcher.fetch({ url: 'https://evil.example/' }))).toBe('blocked_address');
    expect(sent).toHaveLength(0);
  });

  it('blocks a name when only one of its addresses is private', async () => {
    const { fetcher, sent } = setup({ 'evil.example': [PUBLIC, v4('10.0.0.1')] }, {});
    expect(await codeOf(fetcher.fetch({ url: 'https://evil.example/' }))).toBe('blocked_address');
    expect(sent).toHaveLength(0);
  });

  it('does not reveal the private address in the error', async () => {
    const { fetcher } = setup({ 'evil.example': [v4('10.0.0.1')] }, {});
    await expect(fetcher.fetch({ url: 'https://evil.example/' })).rejects.not.toThrow(/10\.0\.0/);
  });

  it('reports names that do not resolve', async () => {
    const { fetcher } = setup({}, {});
    expect(await codeOf(fetcher.fetch({ url: 'https://gone.example/' }))).toBe('dns_failed');
  });

  it('resolves once per hop and hands the checked addresses to the transport', async () => {
    let calls = 0;
    const { fetcher, sent } = setup(
      {},
      { 'https://rebind.example/': reply(200) },
      { resolve: async () => (calls++ === 0 ? [PUBLIC] : [v4('127.0.0.1')]) },
    );
    await fetcher.fetch({ url: 'https://rebind.example/' });
    expect(calls).toBe(1);
    expect(sent[0]?.addresses).toEqual([PUBLIC]);
  });
});

describe('redirects', () => {
  const dns = {
    'acme.example': [PUBLIC],
    'www.acme.example': [v4('8.8.4.4')],
    'evil.example': [v4('10.0.0.1')],
  };

  it('follows them, resolving and pinning each host', async () => {
    const { fetcher, sent } = setup(dns, {
      'https://acme.example/': reply(301, { location: 'https://www.acme.example/' }),
      'https://www.acme.example/': reply(302, { location: '/home#top' }),
      'https://www.acme.example/home': reply(200, {}, 'home'),
    });
    const result = await fetcher.fetch({ url: 'https://acme.example/' });
    expect(result).toMatchObject({
      url: 'https://acme.example/',
      finalUrl: 'https://www.acme.example/home',
      body: 'home',
      redirects: [
        { url: 'https://acme.example/', status: 301 },
        { url: 'https://www.acme.example/', status: 302 },
      ],
    });
    expect(sent.map((s) => s.addresses[0]?.address)).toEqual(['8.8.8.8', '8.8.4.4', '8.8.4.4']);
  });

  it.each([
    ['http://acme.example/', 'scheme_not_allowed'],
    ['https://acme.example:8080/', 'port_not_allowed'],
    ['https://a:b@acme.example/', 'credentials_not_allowed'],
    ['https://169.254.169.254/', 'blocked_address'],
    ['https://[::1]/', 'blocked_address'],
    ['//localhost/', 'blocked_address'],
    ['https://evil.example/', 'blocked_address'],
    ['https://[bad/', 'invalid_redirect'],
  ])('re-checks the target %s (%s)', async (location, code) => {
    const { fetcher, sent } = setup(dns, { 'https://acme.example/': reply(302, { location }) });
    expect(await codeOf(fetcher.fetch({ url: 'https://acme.example/' }))).toBe(code);
    expect(sent).toHaveLength(1);
  });

  it('blocks a host whose address turns private between hops', async () => {
    let calls = 0;
    const { fetcher, sent } = setup(
      {},
      { 'https://acme.example/': reply(302, { location: '/next' }) },
      { resolve: async () => (calls++ === 0 ? [PUBLIC] : [v4('127.0.0.1')]) },
    );
    expect(await codeOf(fetcher.fetch({ url: 'https://acme.example/' }))).toBe('blocked_address');
    expect(sent).toHaveLength(1);
  });

  it('stops at the cap', async () => {
    const { fetcher, sent } = setup(
      dns,
      { 'https://acme.example/': reply(302, { location: '/' }) },
      { maxRedirects: 3 },
    );
    const error = await fetcher.fetch({ url: 'https://acme.example/' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'too_many_redirects' });
    expect((error as FetchError).redirects).toHaveLength(4);
    expect(sent).toHaveLength(4);
  });

  it('returns a redirect status that has no Location header', async () => {
    const { fetcher } = setup(dns, { 'https://acme.example/': reply(302) });
    expect((await fetcher.fetch({ url: 'https://acme.example/' })).status).toBe(302);
  });
});

describe('limits and errors', () => {
  const dns = { 'acme.example': [PUBLIC] };
  const never = () => new Promise<never>(() => {});

  it('times out one request, even when DNS or the transport hangs', async () => {
    const url = 'https://acme.example/';
    const slowSend = setup(dns, {}, { transport: never, requestTimeoutMs: 20 });
    expect(await codeOf(slowSend.fetcher.fetch({ url }))).toBe('timeout');
    const slowDns = setup(dns, {}, { resolve: never, requestTimeoutMs: 20 });
    expect(await codeOf(slowDns.fetcher.fetch({ url }))).toBe('timeout');
  });

  it('times out a redirect chain as a whole', async () => {
    const { fetcher } = setup(
      dns,
      {},
      {
        requestTimeoutMs: 5000,
        totalTimeoutMs: 60,
        maxRedirects: 1000,
        transport: async () => {
          await new Promise((r) => setTimeout(r, 15));
          return reply(302, { location: '/' });
        },
      },
    );
    expect(await codeOf(fetcher.fetch({ url: 'https://acme.example/' }))).toBe('timeout');
  });

  it('reports cancellation by the caller', async () => {
    const { fetcher } = setup(dns, {}, { transport: never });
    const controller = new AbortController();
    const result = codeOf(
      fetcher.fetch({ url: 'https://acme.example/', signal: controller.signal }),
    );
    controller.abort();
    expect(await result).toBe('aborted');
  });

  it('wraps connection errors', async () => {
    const { fetcher } = setup(
      dns,
      {},
      {
        transport: async () => {
          throw Object.assign(new Error('boom'), { code: 'ECONNRESET' });
        },
      },
    );
    await expect(fetcher.fetch({ url: 'https://acme.example/' })).rejects.toMatchObject({
      code: 'network_error',
      message: 'The request failed (ECONNRESET).',
    });
  });

  it('sends the default user agent, and a request can lower but not raise the byte cap', async () => {
    const { fetcher, sent } = setup(dns, {}, { maxBytes: 100 });
    await fetcher.fetch({ url: 'https://acme.example/' });
    await fetcher.fetch({ url: 'https://acme.example/', maxBytes: 10, userAgent: 'Other' });
    await fetcher.fetch({ url: 'https://acme.example/', maxBytes: 1000 });
    expect(sent.map((s) => s.maxBytes)).toEqual([100, 10, 100]);
    expect(sent[0]?.headers['user-agent']).toBe(DEFAULT_USER_AGENT);
    expect(DEFAULT_USER_AGENT).toBe('UnisoulToolsBot (+https://www.unisoul.ai)');
    expect(sent[1]?.headers['user-agent']).toBe('Other');
  });

  it('decodes the declared charset', async () => {
    const latin = { ...reply(200, { 'content-type': 'text/html; charset=iso-8859-1' }) };
    latin.body = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
    const { fetcher } = setup(dns, { 'https://acme.example/': latin });
    expect((await fetcher.fetch({ url: 'https://acme.example/' })).body).toBe('café');
  });
});

// The transport is tested against a server on this machine's loopback interface, over plain
// HTTP. Only the request function is swapped; nothing leaves the machine.
describe('createHttpsTransport', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function serve(listener: RequestListener) {
    server = createServer(listener);
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const seen: RequestOptions[] = [];
    const transport = createHttpsTransport((options, onResponse) => {
      seen.push(options);
      return httpRequest({ ...options, protocol: 'http:', port }, onResponse);
    });
    const send = (maxBytes = 1000) =>
      transport({
        url: new URL('https://pinned.invalid/path?q=1'),
        addresses: [v4('127.0.0.1')],
        headers: { 'user-agent': 'test' },
        maxBytes,
        signal: AbortSignal.timeout(5000),
      });
    return { send, seen };
  }

  it('connects to the given address while keeping the host name', async () => {
    let host: string | undefined;
    let path: string | undefined;
    const { send, seen } = await serve((req, res) => {
      host = req.headers.host;
      path = req.url;
      res.end('ok');
    });
    // pinned.invalid can never resolve, so an answer proves DNS was not used again.
    const response = await send();
    expect(Buffer.from(response.body).toString()).toBe('ok');
    expect(host).toMatch(/^pinned\.invalid/);
    expect(path).toBe('/path?q=1');
    expect(seen[0]).toMatchObject({ port: 443, protocol: 'https:', agent: false });
  });

  it('cuts the body at the byte cap', async () => {
    const { send } = await serve((_req, res) => res.end('x'.repeat(5000)));
    const response = await send(1000);
    expect(response.body.byteLength).toBe(1000);
    expect(response.truncated).toBe(true);
  });

  it('applies the cap after decompression', async () => {
    const { send } = await serve((_req, res) => {
      res.setHeader('content-encoding', 'gzip');
      res.end(gzipSync('x'.repeat(1_000_000)));
    });
    const response = await send(1000);
    expect(response.body.byteLength).toBe(1000);
    expect(response.truncated).toBe(true);
  });

  it('reads brotli and gzipped files', async () => {
    const br = await serve((_req, res) => {
      res.setHeader('content-encoding', 'br');
      res.end(brotliCompressSync('hello'));
    });
    expect(Buffer.from((await br.send()).body).toString()).toBe('hello');
    server?.close();
    const gz = await serve((_req, res) => res.end(gzipSync('<urlset/>')));
    expect(Buffer.from((await gz.send()).body).toString()).toBe('<urlset/>');
  });

  it('rejects when the connection drops or the encoding is broken', async () => {
    const dropped = await serve((req) => req.socket.destroy());
    await expect(dropped.send()).rejects.toThrow();
    server?.close();
    const half = await serve((_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '500' });
      res.write(gzipSync('hello').subarray(0, 12));
      setTimeout(() => res.destroy(), 10);
    });
    await expect(half.send()).rejects.toThrow();
    server?.close();
    const unknown = await serve((_req, res) => {
      res.setHeader('content-encoding', 'zstd');
      res.end('?');
    });
    await expect(unknown.send()).rejects.toMatchObject({ code: 'decode_failed' });
  });

  it('does not wait for the body of a redirect', async () => {
    const { send } = await serve((_req, res) => {
      res.writeHead(302, { location: '/next' });
      res.write('never finishes');
    });
    expect(await send()).toMatchObject({ status: 302, headers: { location: ['/next'] } });
  });
});
