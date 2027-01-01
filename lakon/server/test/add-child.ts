// A process to kill right after a flow's `add` step commits.
import { appendFileSync } from 'node:fs';
import { createApp, flow, t, table } from '../index.ts';

export const notes = table('notes', { text: t.text() });
export const adder = flow('adder', {}, (step) => [
  step.add('note', notes, () => ({ text: 'made' }), (step) => [
    step.email(({ note }) => ({ to: 'a@b.co', subject: note.text, body: note.id })),
  ]),
]);

const [db, record, mode] = process.argv.slice(2) as [string, string, string];
const app = createApp({
  db,
  tables: [notes],
  flows: [adder],
  auth: { secret: 'x'.repeat(32) },
  pollMs: 0,
  leaseMs: 200,
  log: () => {},
  sendEmail: (mail) => appendFileSync(record, `${mail.subject} ${mail.body}\n`),
});
if (mode === 'die') {
  const next = setImmediate;
  globalThis.setImmediate = ((then: () => void) => {
    process.send!('added');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    return next(then);
  }) as typeof setImmediate;
  app.data((data) => data.run(adder, {}));
  await app.tick();
} else {
  while (app.runs().some((run) => run.status === 'active')) {
    await app.tick();
    await new Promise((done) => setTimeout(done, 20));
  }
}
await app.close();
