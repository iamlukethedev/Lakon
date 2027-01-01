// Local demonstration only. Test mail, including one-time codes, goes to this terminal.
import { join, resolve } from 'node:path';

const base = resolve(process.argv[2]);
for (const name of ['lakon', 'react']) {
  const dir = join(base, name, 'server');
  const { config } = await import(join(dir, 'main.ts'));
  const { serve } = await import(join(dir, 'runtime/index.ts'));
  console.log(name === 'lakon' ? 'Lakon' : 'React Native and TypeScript');
  await serve({
    ...config, host: '127.0.0.1', port: 0, db: join(dir, 'preview.db'), web: join(dir, 'web'),
    sendEmail: message => { console.log(name, message.subject, message.body); },
  });
}
