// Calls to other services. URLs come from source code; redirects do not, so they are checked.
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { SendEmail } from './flows.ts';

// Only global unicast is let through: IPv4 minus the special blocks, IPv6 inside 2000::/3 minus its special blocks.
const special4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) special4.addSubnet(address, bits, 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const mapped6 = new BlockList();
mapped6.addSubnet('::ffff:0:0', 96, 'ipv6');
const special6 = new BlockList();
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  special6.addSubnet(address, bits, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  // A zone id only makes sense for a local address.
  if (family === 0 || address.includes('%')) return true;
  if (family === 4) return special4.check(address, 'ipv4');
  // IPv4 rules apply to mapped addresses.
  if (mapped6.check(address, 'ipv6')) return special4.check(address, 'ipv6');
  return !global6.check(address, 'ipv6') || special6.check(address, 'ipv6');
}

/** A DNS lookup that fails if any answer is private; used at connect time so the answer cannot change after. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(new Error(`Refused: ${hostname} is a private address`), '', 4);
    }
    if (options.all) return (callback as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type Hop = {
  url: URL;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  /** True for a redirect target: the connection must refuse private addresses. */
  publicOnly: boolean;
};

/** Sends one POST and does not follow redirects. */
export type Transport = (hop: Hop) => Promise<{ status: number; location?: string | undefined }>;

/** The status line and headers are the answer; the body is never read, so it cannot be large or slow. */
export const makeTransport = (tls: { ca?: string } = {}): Transport =>
  ({ url, headers, body, signal, publicOnly }) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        url,
        { ...tls, method: 'POST', headers, signal, agent: false, ...(publicOnly ? { lookup: publicLookup } : {}) },
        (response) => {
          resolve({ status: response.statusCode ?? 0, location: response.headers.location });
          response.on('error', () => {});
          response.destroy();
        },
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    });

export const httpsTransport: Transport = makeTransport();

export function checkUrl(text: string): URL {
  const url = new URL(text);
  if (url.protocol !== 'https:') throw new Error(`POST needs an https URL: ${text}`);
  if (url.username || url.password) throw new Error('POST URL must not contain a password');
  return url;
}

export type PostOptions = {
  transport: Transport;
  timeoutMs: number;
  headers?: Record<string, string>;
  /** False when the headers carry a key that must not follow a redirect elsewhere. */
  redirects?: boolean;
};

/** POSTs JSON; resolves on 2xx. Only 307 and 308 are followed, and only to public https addresses. */
export async function post(target: string, body: string, key: string, options: PostOptions): Promise<void> {
  let url = checkUrl(target);
  const signal = AbortSignal.timeout(options.timeoutMs);
  const headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    'idempotency-key': key,
    ...options.headers,
  };
  for (let hops = 0; hops <= 5; hops++) {
    const publicOnly = hops > 0;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (publicOnly && isIP(host) && isPrivateAddress(host)) throw new Error('Refused a redirect to a private address');
    let onAbort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error(`POST timed out after ${options.timeoutMs} ms`));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    const sending = options.transport({ url, headers, body, signal, publicOnly });
    const reply = await Promise.race([sending, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
    if (reply.status >= 200 && reply.status < 300) return;
    if ((reply.status === 307 || reply.status === 308) && reply.location && options.redirects !== false) {
      url = checkUrl(new URL(reply.location, url).href);
      continue;
    }
    throw new Error(`POST ${url.host} answered ${reply.status}`);
  }
  throw new Error('POST was redirected too many times');
}

export type Webhook = { url: string; key: string; transport?: Transport; timeoutMs?: number };

/**
 * Email through any HTTPS service that takes JSON: POSTs `{to, subject, body}` with
 * `authorization: Bearer <key>` and an `idempotency-key`. A 2xx answer means accepted.
 */
export function webhookEmail({ url, key, transport = httpsTransport, timeoutMs = 10_000 }: Webhook): SendEmail {
  checkUrl(url);
  return (mail) =>
    post(url, JSON.stringify({ to: mail.to, subject: mail.subject, body: mail.body }), mail.key, {
      transport,
      timeoutMs,
      headers: { authorization: `Bearer ${key}` },
      redirects: false,
    });
}
