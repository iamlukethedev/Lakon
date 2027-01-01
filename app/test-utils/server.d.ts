export function startServer(options?: {
  folder?: string;
  people?: [email: string, role: string, name: string][];
}): Promise<{ fetch: typeof fetch; code(email: string): string | undefined; stop(): void }>;
