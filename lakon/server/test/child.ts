// A real process for crash and two-process tests. It records what it does in a file outside the database.
import { appendFileSync } from 'node:fs';
import { createApp, flow, serve, t, table, type Config } from '../index.ts';

const [db, record, mode] = process.argv.slice(2) as [string, string, string];
const say = (line: string) => appendFileSync(record, `${line}\n`);
/** Stops here for good, so the parent can kill the process at this exact point. */
const hang = () => {
  process.send!('here');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};

export const marks = table('marks', { text: t.text() });
export const work = flow('work', { n: t.number() }, (step) => [
  step.email(({ n }) => ({ to: 'a@b.co', subject: 'first', body: `${n}` })),
  step.do((_, data) => {
    data.add(marks, { text: 'between' });
    say('between-ran');
    if (mode === 'die-in-transaction') hang();
  }),
  step.email(({ n }) => ({ to: 'a@b.co', subject: 'second', body: `${n}` })),
  step.do((_, data) => void data.add(marks, { text: 'end' })),
]);

const config: Config = {
  db,
  tables: [marks],
  flows: [work],
  auth: { secret: 'x'.repeat(32) },
  pollMs: 0,
  // The two live workers compete for unclaimed jobs. Keep their shared clock
  // still so a scheduling pause cannot simulate a crash during a send.
  // Only the crash and recovery cases need real time to reclaim a job.
  clock: mode === 'seed' || mode === 'work' ? () => Date.UTC(2026, 0, 1) : Date.now,
  leaseMs: 300,
  log: () => {},
  sendEmail: (mail) => {
    say(`${mail.subject} ${mail.body} ${mail.key}`);
    if (mode === 'die-mid-send' && mail.subject === 'second') hang();
    // Slow enough for the parent to ask for a shutdown meanwhile.
    if (mode === 'serve') return new Promise<void>((done) => setTimeout(done, 300));
    return undefined;
  },
};

if (mode === 'explode') {
  // A sender whose library throws outside the promise: the process dies in the middle of every attempt.
  const fail = flow('fail', {}, (step) => [step.do((_, data) => void data.add(marks, { text: 'gave up' }))]);
  const boom = flow('boom', {}, (step) => [
    step.email(() => ({ to: 'a@b.co', subject: 'boom', body: 'b' }), {
      onFail: [step.do((_, data) => data.run(fail, {}))],
    }),
  ]);
  const app = createApp({
    ...config,
    flows: [boom, fail],
    leaseMs: 100,
    sendEmail: () => {
      say('boom');
      setImmediate(() => {
        throw new Error('library bug');
      });
      return new Promise<void>(() => {});
    },
  });
  if (!app.runs().length) app.data((data) => data.run(boom, {}));
  while (app.runs().some((run) => run.status === 'active')) {
    await app.tick();
    await new Promise((done) => setTimeout(done, 20));
  }
  await app.close();
} else if (mode === 'serve') {
  const served = await serve({ ...config, port: 0, pollMs: 20 });
  served.data((data) => data.run(work, { n: 1 }));
} else {
  const app = createApp(config);

  if (mode === 'seed') app.data((data) => Array.from({ length: 30 }, (_, n) => data.run(work, { n })));
  else if (mode === 'die-between') {
    // Stop right after the first step is committed, before the next one starts.
    const send = process.send?.bind(process);
    const check = setImmediate;
    globalThis.setImmediate = ((next: () => void) => {
      send!('here');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      return check(next);
    }) as typeof setImmediate;
    app.data((data) => data.run(work, { n: 1 }));
    await app.tick();
  } else {
    if (mode.startsWith('die-')) app.data((data) => data.run(work, { n: 1 }));
    if (mode === 'work') {
      process.send!('ready');
      await new Promise((go) => process.once('message', go));
    }
    const unfinished = () => app.runs().some((run) => run.status === 'active');
    while (unfinished()) {
      await app.tick();
      await new Promise((done) => setTimeout(done, 20));
    }
  }
  if (process.connected) process.disconnect?.();
  await app.close();
}
