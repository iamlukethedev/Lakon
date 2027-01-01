// Who is calling.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

export type Identity = { id: string; role: string };
export type Authenticate = (request: IncomingMessage) => Identity | null | Promise<Identity | null>;

export function secretFrom(secret: string | undefined): string {
  const value = secret ?? process.env.LAKON_SECRET;
  if (!value || value.length < 32) throw new Error('LAKON_SECRET must be set to at least 32 characters');
  return value;
}

const sign = (data: string, secret: string): string => createHmac('sha256', secret).update(data).digest('base64url');

/** A signed bearer token. `expiresIn` is in seconds. */
export function issueToken(user: Identity, options: { expiresIn: number; secret?: string; now?: number }): string {
  if (!user.id || !user.role || !(Number.isFinite(options.expiresIn) && options.expiresIn > 0)) throw new Error('A token needs an id, a role and a lifetime');
  const exp = Math.floor((options.now ?? Date.now()) / 1000 + options.expiresIn);
  const data = `v1.${Buffer.from(JSON.stringify({ sub: user.id, role: user.role, exp })).toString('base64url')}`;
  return `${data}.${sign(data, secretFrom(options.secret))}`;
}

export function verifyToken(token: string, secret: string, now: number): Identity | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const expected = Buffer.from(sign(`v1.${parts[1]}`, secret));
  const given = Buffer.from(parts[2]!);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  // The signature is good, so the payload is ours.
  const { sub, role, exp } = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()) as Record<string, unknown>;
  if (typeof sub !== 'string' || typeof role !== 'string' || typeof exp !== 'number' || exp * 1000 <= now) return null;
  return { id: sub, role };
}

export function bearer(secret: string | undefined, clock: () => number): Authenticate {
  const key = secretFrom(secret);
  return (request) => {
    const match = /^Bearer ([A-Za-z0-9._-]{1,4096})$/i.exec(request.headers.authorization ?? '');
    return match ? verifyToken(match[1]!, key, clock()) : null;
  };
}

/** Development only: believes the `x-user` and `x-role` headers. */
export const devHeaders: Authenticate = (request) => {
  const id = request.headers['x-user'];
  const role = request.headers['x-role'];
  return typeof id === 'string' && id && typeof role === 'string' && role ? { id, role } : null;
};

export const isLoopback = (address: string | undefined): boolean =>
  address === '::1' || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address ?? '');

/** Headers a proxy adds. Behind one, every caller looks local, so dev mode refuses them. */
export const cameThroughProxy = (headers: IncomingMessage['headers']): boolean =>
  Object.keys(headers).some((name) => /^(forwarded|via|x-real-ip|x-forwarded-.*)$/.test(name));

/**
 * What rate limits count as one caller: an IPv4 address, or an IPv6 /56, which one customer can fill. A proxy
 * may add a port. Anything that is not an address is one caller, so inventing values gains nothing.
 */
export function network(address: string): string {
  const bare = /^\[([^\]]*)\](?::\d+)?$/.exec(address)?.[1] ?? /^([\d.]+):\d+$/.exec(address)?.[1] ?? address;
  const plain = bare.replace(/%.*$/, '');
  if (isIP(plain) === 4) return plain;
  if (isIP(plain) !== 6) return 'unknown';
  // One spelling: lower case, hex groups, the longest run of zeros as "::".
  const [head = '', tail] = new URL(`http://[${plain}]`).hostname.slice(1, -1).split('::') as [string, string?];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = (tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right])
    .map((group) => parseInt(group, 16));
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return [groups[0]!, groups[1]!, groups[2]!, groups[3]! & 0xff00].map((group) => group.toString(16)).join(':');
}
