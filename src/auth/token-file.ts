import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface SecretStore {
  get(account: string): string | null;
  set(account: string, secret: string): void;
}

// Tokens live in one JSON file that only its owner can read, at the path
// XERO_TOKEN_FILE names. Every server process that uses the same client ID
// reads and writes it, under TokenManager's lock.
export class FileStore implements SecretStore {
  constructor(private readonly path: string) {}

  private read(): Record<string, string> {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    try {
      return JSON.parse(text) as Record<string, string>;
    } catch {
      throw new Error(`${this.path} is not valid JSON; fix or delete it and log in again.`);
    }
  }

  get(account: string): string | null {
    return this.read()[account] ?? null;
  }

  // Written to a temporary file and renamed over the old one, so a reader
  // never sees half a file and a crash never leaves one.
  set(account: string, secret: string): void {
    const values = { ...this.read(), [account]: secret };
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

export class MemoryStore implements SecretStore {
  readonly values = new Map<string, string>();
  get(account: string): string | null {
    return this.values.get(account) ?? null;
  }
  set(account: string, secret: string): void {
    this.values.set(account, secret);
  }
}
