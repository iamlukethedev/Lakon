// Routes: method, path template, who may call it, inputs and a synchronous handler.
import type { Data } from './data.ts';
import { assertPlain } from './errors.ts';
import { holdsPassword, holdsPhoto, type Shape, type Values } from './schema.ts';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Allow = 'anyone' | 'signedIn' | readonly [string, ...string[]];

type PathParams<P extends string> = P extends `${string}{${infer Name}}${infer Rest}`
  ? { [K in Name]: string } & PathParams<Rest>
  : {};

export type User<A extends Allow = Allow> = A extends 'anyone'
  ? { id: string | null; role: string | null }
  : { id: string; role: string };

export type Context<P = Record<string, string>, I = Record<string, unknown>, A extends Allow = Allow> = Data & {
  params: P;
  inputs: I;
  user: User<A>;
  /**
   * Under `allow anyone` only: the same text for one address and browser for up to 180 days, and nothing
   * about them. Reading it anywhere else is an error. Not to be sent to a page.
   */
  visitor: string;
  /** 409, or `status`, with `message` unless `condition` holds. */
  require(condition: unknown, message: string, status?: number): void;
  /** 409, or `status`, with `message`; `return ctx.fail(...)` narrows types. `field` is the input it is about. */
  fail(message: string, status?: number, field?: string): never;
};

export type Route = {
  method: Method;
  path: string;
  allow: Allow;
  input: Shape;
  before?: (context: Context<any, any, any>) => unknown;
  beforePassword?: (context: Context<any, any, any>) => void;
  handler: (context: Context<any, any, any>) => unknown;
};

export function checkRoute(route: Route): Route {
  const { method, path, allow } = route;
  const roles = Array.isArray(allow) && allow.length > 0 && allow.every((r) => typeof r === 'string' && r);
  if (!(allow === 'anyone' || allow === 'signedIn' || roles)) {
    throw new Error(`${method} ${path}: "allow" must be 'anyone', 'signedIn' or a list of roles`);
  }
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error(`Bad method ${method}`);
  if (!/^(\/([A-Za-z0-9_.~-]+|\{[A-Za-z][A-Za-z0-9_]*\}))+$|^\/$/.test(path)) throw new Error(`Bad path ${path}`);
  for (const [name, field] of Object.entries(route.input)) {
    if (holdsPassword(field)) {
      const at = `${method} ${path}: input ${name}`;
      if (field.kind !== 'password') throw new Error(`${at}: a password is an input of its own, not part of a list or an object`);
      if (method === 'GET' || method === 'DELETE') throw new Error(`${at}: a ${method} takes no password`);
      // Only sign-in's own takes one that may be left out.
      if (field.rules.fallback !== undefined || (field.rules.optional && !path.startsWith('/_'))) throw new Error(`${at}: a password has no default and is not optional`);
      if (Object.values(route.input).filter(holdsPassword).length > 1) throw new Error(`${at}: one password to a route`);
    }
    if (!holdsPhoto(field)) continue;
    const at = `${method} ${path}: input ${name}`;
    if (field.kind !== 'photo') throw new Error(`${at}: a picture is an input of its own, not part of a list or an object`);
    if (method === 'GET' || method === 'DELETE') throw new Error(`${at}: a ${method} takes no picture`);
    if (allow === 'anyone') throw new Error(`${at}: only signed-in people upload, so this cannot "allow anyone"`);
    if (field.rules.fallback !== undefined) throw new Error(`${at}: a picture has no default`);
  }
  assertPlain(route.handler, `${method} ${path}: the handler`);
  if (route.before) assertPlain(route.before, `${method} ${path}: "before"`);
  if (route.beforePassword) assertPlain(route.beforePassword, method + ' ' + path + ': beforePassword');
  return route;
}

export function route<const P extends string, const A extends Allow, S extends Shape = {}>(
  method: Method,
  path: P,
  options: {
    allow: A;
    input?: S;
    /** Generated registration checks before the first write. Runs only on a rejected password. */
    beforePassword?: (context: Context<PathParams<P>, Values<S>, A>) => void;
    /** Runs after `allow` and before the inputs are refused, in the same transaction: load here what `{id}` names, so that it answers 404 before 400. */
    before?: (context: Context<PathParams<P>, Record<string, never>, A>) => void;
  },
  handler: (context: Context<PathParams<P>, Values<S>, A>) => unknown,
): Route {
  const before = options.before ? { before: options.before as Route['handler'] } : {};
  const registration = options.beforePassword ? { beforePassword: options.beforePassword as NonNullable<Route['beforePassword']> } : {};
  return checkRoute({ method, path, ...registration, allow: options.allow, input: options.input ?? {}, ...before, handler: handler as Route['handler'] });
}
