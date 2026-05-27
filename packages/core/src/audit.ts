import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AuditEvent } from './types.js';

export class AuditLogger {
  private filePath: string;
  private ready: Promise<void>;
  private listeners = new Set<(e: AuditEvent) => void>();

  constructor(filePath: string) {
    this.filePath = filePath;
    this.ready = mkdir(dirname(filePath), { recursive: true }).then(() => undefined);
  }

  static today(logsDir: string): AuditLogger {
    const date = new Date().toISOString().slice(0, 10);
    return new AuditLogger(join(logsDir, `council-${date}.jsonl`));
  }

  async log(event: AuditEvent): Promise<void> {
    await this.ready;
    await appendFile(this.filePath, JSON.stringify(event) + '\n', 'utf8');
    for (const fn of this.listeners) {
      try { fn(event); } catch { /* ignore */ }
    }
  }

  subscribe(fn: (e: AuditEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  path(): string {
    return this.filePath;
  }
}
