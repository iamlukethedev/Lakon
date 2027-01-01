/// <reference types="expo/types" />
import { Platform } from 'react-native';

/**
 * A browser asks the server that gave it the page, which keeps it signed in by a cookie that scripts
 * cannot read. A phone asks the address it was built with, and holds a token itself.
 */
const web = Platform.OS === 'web';
const BASE_URL = web ? '' : (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4010');

/** Where every api is on the server; screens write the path alone. */
const API = '/_api';
export const apiUrl = (path: string) => `${BASE_URL}${API}${path}`;

/**
 * Where a picture is to be had: an `https` address as it is, a file of the project (`/files/...`) from the
 * server, and nothing else. Over `http`, then, only that server.
 */
export function fileUrl(address: string): string | undefined {
  if (/^https:\/\//i.test(address)) return address;
  const path = BASE_URL && address.startsWith(`${BASE_URL}/`) ? address.slice(BASE_URL.length) : address;
  if (!path.startsWith('/files/') || /\/(\.|%2e){1,2}([/?#]|$)/i.test(path)) return undefined;
  try {
    return `${BASE_URL}${encodeURI(path)}`;
  } catch {
    return undefined; // Half of a character.
  }
}

export const wsUrl = (path: string) => `${(web ? window.location.origin : BASE_URL).replace(/^http/, 'ws')}${API}${path}`;

/** Calls `again` when a browser window is returned to, where there is no pull to refresh. Returns what stops it. */
export function onReturn(again: () => void): (() => void) | undefined {
  if (!web) return undefined;
  window.addEventListener('focus', again);
  return () => window.removeEventListener('focus', again);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** What was wrong with each input, when the server says. */
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** For a request that never got an answer: the browser's and the phone's own words for it mean nothing to people. */
const UNREACHABLE = 'Can’t reach the server. Check your connection.';

interface RequestOptions {
  offline?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Asked on a timer, with nobody acting: it keeps no session alive. */
  poll?: boolean;
}

/** Who is signed in, for an app that has sign-in: it gives the token and hears what the server says of it. */
export interface Auth {
  token(): string | undefined;
  /** A browser's cookie can change while a request is on its way. */
  session?(): number;
  /** The server sent a fresh token in place of `used`. */
  renewed(token: string, used: string): void;
  /** The server no longer accepts `used`, which is empty where a cookie holds the token. */
  refused(used: string, poll?: boolean): void;
}

let auth: Auth | undefined;
export const setAuth = (next: Auth | undefined) => {
  auth = next;
};

// Native image requests bypass api(). Never forward credentials to external image URLs.
export function photoHeaders(path: string): Record<string, string> | undefined {
  if (web || !/^\/files\/_p\/[0-9a-f]{32}\?e=[1-9]\d{0,11}&s=[A-Za-z0-9_-]{43}$/.test(path)) return undefined;
  const token = auth?.token();
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

let busy = 0;
let changes = 0;
/** Says that something is being changed: a request, or the steps of an action. Returns what says it has ended. */
export function working(): () => void {
  busy++;
  changes++;
  return () => {
    busy--;
    changes++;
  };
}

/**
 * Nothing while something is being changed, else a number that any change since moves on: an answer asked for by a
 * timer is used only if the number is the same when it arrives as when it was asked for.
 */
export const standing = (): number | undefined => (busy ? undefined : changes);

const forbidding = new Set<() => void>();
/** Hears of every request refused as not allowed, which a change of role made elsewhere would explain. */
export function onForbidden(listener: () => void): () => void {
  forbidding.add(listener);
  return () => void forbidding.delete(listener);
}

const listeners = new Set<(path: string) => void>();
/** Hears of every request that changed something on the server. Returns what stops it. */
export function onWrite(listener: (path: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export async function api<T = void>(path: string, options: RequestOptions = {}): Promise<T> {
  if ((options.method ?? 'GET') === 'GET') return send<T>(path, options);
  // Only a write stopped before transmission is known not to have reached the server.
  if (options.offline && globalThis.navigator?.onLine === false) throw new ApiError(options.offline, 0);
  const done = working();
  try {
    return await send<T>(path, options);
  } finally {
    done();
  }
}

async function send<T>(path: string, { method = 'GET', body, poll = false }: RequestOptions): Promise<T> {
  const asked = poll ? standing() : undefined;
  const session = auth?.session?.();
  const token = auth?.token();
  // Has the server read the cookie. A page elsewhere cannot send it: the browser asks the server first.
  const headers: Record<string, string> = web ? { 'X-Lakon-Client': 'web' } : {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (poll) headers['X-Lakon-Poll'] = '1';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(apiUrl(path), {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError(UNREACHABLE, 0);
  });

  const current = session === auth?.session?.();
  if (current && token) {
    const fresh = response.headers?.get('x-lakon-token');
    if (fresh && !poll) auth?.renewed(fresh, token);
  }
  // A poll's refusal that arrives after something has changed, such as signing in again, says nothing.
  if (current && response.status === 401 && (!poll || standing() === asked)) {
    if (token) auth?.refused(token, poll);
    if (web) auth?.refused('', poll);
  }
  // Not `/_me`: that is what a listener asks, and it would ask for ever.
  if (response.status === 403 && !poll && path !== '/_me') forbidding.forEach((listener) => listener());

  const text = await response.text();
  if (!response.ok) {
    const said = refusal(text);
    throw new ApiError(said?.message ?? `Request failed (${response.status})`, response.status, said?.fields);
  }
  if (method !== 'GET') listeners.forEach((listener) => listener(path));
  return (text ? JSON.parse(text) : undefined) as T;
}

/** What the server said was wrong: `{error, fields?}`. */
function refusal(text: string): { message: string; fields?: Record<string, string> } | undefined {
  try {
    const reply: unknown = JSON.parse(text);
    if (typeof reply !== 'object' || reply === null || !('error' in reply) || typeof reply.error !== 'string') return undefined;
    const given = 'fields' in reply && typeof reply.fields === 'object' && reply.fields !== null ? Object.entries(reply.fields) : [];
    const fields = given.map(([name, problem]) => [name, String(problem)] as const);
    // A message about one field is not said twice over.
    const more = fields.filter(([, problem]) => problem !== reply.error).map(([name, problem]) => `${name}: ${problem}`);
    return { message: [reply.error, ...more].join('\n'), ...(fields.length ? { fields: Object.fromEntries(fields) } : {}) };
  } catch {
    return undefined;
  }
}

/** Whether asking again could end otherwise: nothing answered, or the server failed. */
export const retriable = (error: unknown) => !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error');
