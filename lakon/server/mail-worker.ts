// The thread behind mailer.ts.
import { parentPort, workerData } from 'node:worker_threads';
import { describe } from './errors.ts';
import { webhookEmail } from './outbound.ts';
import type { Mail, MailerOptions } from './mailer.ts';

const send = webhookEmail(workerData as MailerOptions);

parentPort!.on('message', async ({ id, mail }: { id: number; mail: Mail }) => {
  try {
    if (mail.to) await send(mail);
    parentPort!.postMessage({ id });
  } catch (error) {
    parentPort!.postMessage({ id, error: describe(error) });
  }
});
