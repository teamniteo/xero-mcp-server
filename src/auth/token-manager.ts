import { mkdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "./keychain.js";

export const TOKEN_URL = "https://identity.xero.com/connect/token";
export const CONNECTIONS_URL = "https://api.xero.com/connections";

// Refresh this long before Xero's stated expiry, so a token never runs out
// halfway through a tool call.
const EXPIRY_MARGIN_MS = 120_000;
const LOCK_WAIT_MS = 30_000;
const LOCK_STALE_MS = 60_000;

type Fetch = typeof fetch;

interface CachedAccess {
  token: string;
  expiresAt: number;
}

export interface Connection {
  tenantId: string;
  tenantName: string;
  tenantType: string;
}

export const refreshKey = (clientId: string) => `${clientId}:refresh`;
export const accessKey = (clientId: string) => `${clientId}:access`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One refresh token is shared by every server instance (one per org) that
// uses the same Xero app. Xero rotates it on each use and invalidates the old
// one, so two processes refreshing at once would lock each other out. Every
// refresh therefore happens under a cross-process lock, and re-reads the
// store inside it in case another process refreshed first.
export class TokenManager {
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly clientId: string,
    private readonly store: SecretStore,
    private readonly fetchImpl: Fetch = fetch,
    private readonly lockDir = join(homedir(), "Library", "Caches", "xero-mcp-server", `${clientId}.lock`),
    private readonly now: () => number = Date.now,
  ) {}

  private cached(): string | null {
    const raw = this.store.get(accessKey(this.clientId));
    if (!raw) return null;
    try {
      const c = JSON.parse(raw) as CachedAccess;
      return c.expiresAt - EXPIRY_MARGIN_MS > this.now() ? c.token : null;
    } catch {
      return null;
    }
  }

  async getAccessToken(): Promise<string> {
    const hit = this.cached();
    if (hit) return hit;
    // Concurrent tool calls in this process share one refresh.
    this.inflight ??= this.withLock(() => this.refresh()).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async refresh(): Promise<string> {
    const hit = this.cached();
    if (hit) return hit;

    const refreshToken = this.store.get(refreshKey(this.clientId));
    if (!refreshToken) {
      throw new Error("No Xero login found in the Keychain. Run: xero-mcp-server login");
    }
    const res = await this.fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body:
        `grant_type=refresh_token&client_id=${encodeURIComponent(this.clientId)}` +
        `&refresh_token=${encodeURIComponent(refreshToken)}`,
    });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(
        `Xero refused the token refresh (${res.status}): ${detail}. ` +
          "If the login lapsed (60 days unused), run: xero-mcp-server login",
      );
    }
    const body = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
    // The new refresh token first: once Xero has answered, the old one is dead.
    this.saveTokens(body);
    return body.access_token;
  }

  saveTokens(body: { access_token: string; refresh_token: string; expires_in: number }): void {
    this.store.set(refreshKey(this.clientId), body.refresh_token);
    this.store.set(
      accessKey(this.clientId),
      JSON.stringify({ token: body.access_token, expiresAt: this.now() + body.expires_in * 1000 }),
    );
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    mkdirSync(join(this.lockDir, ".."), { recursive: true });
    const deadline = this.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        mkdirSync(this.lockDir); // atomic: fails if another process holds it
        break;
      } catch {
        try {
          if (this.now() - statSync(this.lockDir).mtimeMs > LOCK_STALE_MS) {
            rmSync(this.lockDir, { recursive: true, force: true });
            continue;
          }
        } catch {
          continue; // released between our mkdir and stat
        }
        if (this.now() > deadline) throw new Error(`Timed out waiting for ${this.lockDir}`);
        await sleep(200);
      }
    }
    try {
      return await fn();
    } finally {
      rmSync(this.lockDir, { recursive: true, force: true });
    }
  }

  async connections(accessToken: string): Promise<Connection[]> {
    const res = await this.fetchImpl(CONNECTIONS_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Xero /connections failed (${res.status}): ${await res.text()}`);
    return (await res.json()) as Connection[];
  }
}

// The token sees every org its user connected to this app. Pick one by exact
// name, never by position: the first org in the list is whichever Xero happens
// to return first.
export function pickTenant(connections: Connection[], expectedName: string): Connection {
  const orgs = connections.filter((c) => c.tenantType === "ORGANISATION");
  const match = orgs.filter((c) => c.tenantName === expectedName);
  if (match.length === 1) return match[0];
  const names = orgs.map((c) => `"${c.tenantName}"`).join(", ") || "none";
  throw new Error(
    match.length === 0
      ? `Xero org "${expectedName}" is not connected to this login. Connected: ${names}.`
      : `Several connected orgs are named "${expectedName}"; refusing to guess.`,
  );
}
