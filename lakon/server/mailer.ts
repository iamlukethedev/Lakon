// Sign-in codes are sent from a thread of their own. Sending only for emails that exist would otherwise slow
// the requests around it, and so tell a stranger which emails exist.
import { Worker } from 'node:worker_threads';
import type { Email } from './flows.ts';

export type MailerOptions = { url: string; key: string; timeoutMs: number };
export type Mail = Email & { key: string };

type Waiting = { resolve(): void; reject(error: Error): void };

export class Mailer {
  private options: MailerOptions;
  private worker: Worker | undefined;
  private waiting = new Map<number, Waiting>();
  private last = 0;

  constructor(options: MailerOptions) {
    this.options = options;
  }

  /** Resolves when the webhook has accepted the message. A message with an empty `to` is dropped there. */
  send(mail: Mail): Promise<void> {
    const worker = (this.worker ??= this.start());
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.ref();
      worker.postMessage({ id, mail });
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL('./mail-worker.ts', import.meta.url), { workerData: this.options });
    const lost = (error: Error) => {
      if (this.worker !== worker) return;
      // The next message starts another.
      this.worker = undefined;
      for (const { reject } of this.waiting.values()) reject(error);
      this.waiting.clear();
    };
    worker.on('message', ({ id, error }: { id: number; error?: string }) => {
      const waiting = this.waiting.get(id);
      this.waiting.delete(id);
      if (!this.waiting.size) worker.unref();
      if (error === undefined) waiting?.resolve();
      else waiting?.reject(new Error(error));
    });
    worker.on('error', lost);
    worker.on('exit', () => lost(new Error('The mail thread stopped')));
    return worker;
  }

  async close(): Promise<void> {
    await this.worker?.terminate();
  }
}
