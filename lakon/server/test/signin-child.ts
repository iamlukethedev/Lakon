// A second server process on the same database. Codes are appended to a file.
import { appendFileSync } from 'node:fs';
import { createApp } from '../index.ts';
import { config } from '../example/signin.ts';

const [db, record, secret] = process.argv.slice(2) as [string, string, string];
const app = createApp({
  ...config,
  db,
  auth: { secret },
  pollMs: 0,
  log: () => {},
  sendEmail: (mail) => appendFileSync(record, `${mail.body}\n`),
});
const { url } = await app.listen(0);
process.send!(url);
process.on('message', () => {
  process.disconnect!();
  void app.close();
});
