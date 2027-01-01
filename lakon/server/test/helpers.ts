import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, issueToken, type App, type Config } from '../index.ts';

// A webhook configured in the shell must never receive mail from a test. Child processes inherit this.
delete process.env.LAKON_EMAIL_WEBHOOK_URL;
delete process.env.LAKON_EMAIL_WEBHOOK_KEY;
delete process.env.LAKON_TRUST_PROXY;

export const SECRET = 'test-secret-test-secret-test-secret!';

export function tempDir(): { dir: string; db: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'lakon-'));
  return { dir, db: join(dir, 'app.db'), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export type Reply = { status: number; body: any; headers: Headers };
export type Harness = {
  app: App;
  url: string;
  db: string;
  logs: string[];
  clock: { now: number };
  call(method: string, path: string, options?: { role?: string | null; body?: unknown; headers?: Record<string, string> }): Promise<Reply>;
  close(): Promise<void>;
};

/** A route's address on the wire. */
export const wire = (path: string) => (path.startsWith('/_api/') || path === '/_health' ? path : `/_api${path}`);

export async function start(config: Partial<Config> = {}): Promise<Harness> {
  const temp = tempDir();
  const logs: string[] = [];
  const clock = { now: Date.parse('2026-05-01T12:00:00Z') };
  const app = createApp({
    db: temp.db,
    auth: { secret: SECRET },
    clock: () => clock.now,
    log: (line) => logs.push(line),
    pollMs: 0,
    ...config,
  });
  const { url } = await app.listen(0);
  return {
    app,
    url,
    db: config.db ?? temp.db,
    logs,
    clock,
    async call(method, path, { role = 'staff', body, headers = {} } = {}) {
      const all: Record<string, string> = { ...headers };
      if (role) all.authorization = `Bearer ${issueToken({ id: `${role}-1`, role }, { expiresIn: 3600, secret: SECRET, now: clock.now })}`;
      if (body !== undefined) all['content-type'] ??= 'application/json';
      const response = await fetch(url + wire(path), {
        method,
        headers: all,
        body: body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers };
    },
    async close() {
      await app.close();
      temp.remove();
    },
  };
}
