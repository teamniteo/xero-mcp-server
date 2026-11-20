import { execFileSync } from "node:child_process";

// Secrets are kept in the macOS login Keychain, never in a file or an
// environment variable. Each value is one generic-password item under this
// service, keyed by account name.
export const KEYCHAIN_SERVICE = "xero-mcp-server";

// `security` exits with errSecItemNotFound when the item does not exist.
export const ERR_SEC_ITEM_NOT_FOUND = 44;

export interface SecretStore {
  get(account: string): string | null;
  set(account: string, secret: string): void;
}

// Quote a value for `security -i`, which parses its input like a shell line.
function quote(value: string): string {
  return `"${value.replace(/(["\\])/g, "\\$1")}"`;
}

export class KeychainStore implements SecretStore {
  constructor(private readonly service = KEYCHAIN_SERVICE) {}

  // Only "item not found" means there is no value. Any other failure (a
  // locked keychain, a denied access prompt, no `security` binary) is raised
  // as itself, so it is not mistaken for a missing login.
  get(account: string): string | null {
    try {
      return execFileSync(
        "security",
        ["find-generic-password", "-s", this.service, "-a", account, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ).trim();
    } catch (error) {
      const e = error as { status?: number | null; stderr?: string | Buffer; message?: string };
      if (e.status === ERR_SEC_ITEM_NOT_FOUND) return null;
      const detail = String(e.stderr ?? "").trim() || e.message || String(error);
      throw new Error(`Could not read "${account}" from the Keychain: ${detail}`);
    }
  }

  // Written through `security -i` on stdin so the secret never appears in a
  // process's argument list, where any local user could read it with `ps`.
  set(account: string, secret: string): void {
    execFileSync("security", ["-i"], {
      input: `add-generic-password -U -s ${quote(this.service)} -a ${quote(account)} -w ${quote(secret)}\n`,
      stdio: ["pipe", "ignore", "pipe"],
    });
    if (this.get(account) !== secret) {
      throw new Error(`Could not write "${account}" to the Keychain.`);
    }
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
