import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "./token-file.js";

export const TOKEN_URL = "https://identity.xero.com/connect/token";
export const CONNECTIONS_URL = "https://api.xero.com/connections";

// Refresh this long before Xero's stated expiry, so a token never runs out
// halfway through a tool call.
const EXPIRY_MARGIN_MS = 120_000;
// The lock timings depend on each other:
//   - a token request is aborted after REQUEST_TIMEOUT_MS, so a live holder
//     never keeps the lock longer than that plus two token file writes;
//   - only a lock older than LOCK_STALE_MS is taken over, which is longer
//     than any live holder keeps it;
//   - a waiter waits LOCK_WAIT_MS, longer than LOCK_STALE_MS, so a lock left
//     by a crashed process is always taken over before the waiter gives up.
export const REQUEST_TIMEOUT_MS = 20_000;
export const LOCK_STALE_MS = 30_000;
export const LOCK_WAIT_MS = 45_000;

type Fetch = typeof fetch;

interface CachedAccess {
  token: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export interface Connection {
  tenantId: string;
  tenantName: string;
  tenantType: string;
}

export const refreshKey = (clientId: string) => `${clientId}:refresh`;
export const accessKey = (clientId: string) => `${clientId}:access`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const form = (params: Record<string, string>) =>
  Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

// One refresh token is shared by every server instance (one per org) that
// uses the same Xero app. Xero rotates it on each use and invalidates the old
// one, so two processes refreshing at once would lock each other out. Every
// refresh therefore happens under a cross-process lock, and re-reads the
// store inside it in case another process refreshed first.
export class TokenManager {
  private inflight: Promise<string> | null = null;
  // The access token this process last saw, so a tool call does not read the
  // token file while the token is still valid.
  private memo: CachedAccess | null = null;

  constructor(
    private readonly clientId: string,
    private readonly store: SecretStore,
    private readonly fetchImpl: Fetch = fetch,
    private readonly lockDir = join(homedir(), "Library", "Caches", "xero-mcp-server", `${clientId}.lock`),
    private readonly now: () => number = Date.now,
  ) {}

  private fresh(c: CachedAccess | null): string | null {
    return c && c.expiresAt - EXPIRY_MARGIN_MS > this.now() ? c.token : null;
  }

  private stored(): CachedAccess | null {
    const raw = this.store.get(accessKey(this.clientId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as CachedAccess;
    } catch {
      return null;
    }
  }

  async getAccessToken(): Promise<string> {
    const hit = this.fresh(this.memo);
    if (hit) return hit;
    // Concurrent tool calls in this process share one token file read and, if
    // needed, one refresh.
    this.inflight ??= this.load().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async load(): Promise<string> {
    const stored = this.stored();
    const hit = this.fresh(stored);
    if (hit) {
      this.memo = stored;
      return hit;
    }
    return this.withLock((stillOwner) => this.refresh(stillOwner));
  }

  private async refresh(stillOwner: () => boolean): Promise<string> {
    // Another process may have refreshed while this one waited for the lock.
    const stored = this.stored();
    const hit = this.fresh(stored);
    if (hit) {
      this.memo = stored;
      return hit;
    }

    const refreshToken = this.store.get(refreshKey(this.clientId));
    if (!refreshToken) {
      throw new Error("No Xero login found in the token file. Run: xero-mcp-server login");
    }
    const body = await this.requestToken(
      { grant_type: "refresh_token", client_id: this.clientId, refresh_token: refreshToken },
      "Xero refused the token refresh",
      "If the login lapsed (60 days unused), run: xero-mcp-server login",
    );
    if (!body.refresh_token) throw new Error("Xero's token refresh returned no refresh token.");
    // If another process took the lock over, it is refreshing too, and
    // whichever token it saves is the one Xero still accepts. Writing ours
    // over it would leave a dead token in the token file.
    if (!stillOwner()) {
      throw new Error(`Lost ${this.lockDir} during the token refresh; retry the call.`);
    }
    return this.saveTokens({ ...body, refresh_token: body.refresh_token });
  }

  // Exchange an authorisation code from the PKCE login for tokens, and store
  // them. Runs under the lock so it cannot race a running server's refresh.
  async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<string> {
    return this.withLock(async () => {
      const body = await this.requestToken(
        {
          grant_type: "authorization_code",
          client_id: this.clientId,
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        "Token exchange failed",
      );
      if (!body.refresh_token) {
        throw new Error("Xero returned no refresh token. Is offline_access among the scopes?");
      }
      return this.saveTokens({ ...body, refresh_token: body.refresh_token });
    });
  }

  private async requestToken(params: Record<string, string>, failure: string, hint?: string): Promise<TokenResponse> {
    let res: Response;
    try {
      res = await this.fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: form(params),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError"
        ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} s`
        : String(error);
      throw new Error(`${failure}: ${reason}`);
    }
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`${failure} (${res.status}): ${detail}.${hint ? ` ${hint}` : ""}`);
    }
    return (await res.json()) as TokenResponse;
  }

  private saveTokens(body: Required<TokenResponse>): string {
    // The new refresh token first: once Xero has answered, the old one is dead.
    this.store.set(refreshKey(this.clientId), body.refresh_token);
    const access = { token: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
    this.store.set(accessKey(this.clientId), JSON.stringify(access));
    this.memo = access;
    return body.access_token;
  }

  // mkdir is atomic, so only one process creates the lock directory. The
  // owner file inside it lets the holder tell whether the lock is still its
  // own before it writes tokens or removes the lock.
  private async withLock<T>(fn: (stillOwner: () => boolean) => Promise<T>): Promise<T> {
    mkdirSync(join(this.lockDir, ".."), { recursive: true });
    const id = randomBytes(16).toString("hex");
    const ownerFile = join(this.lockDir, "owner");
    const stillOwner = () => {
      try {
        return readFileSync(ownerFile, "utf8") === id;
      } catch {
        return false;
      }
    };
    const deadline = this.now() + LOCK_WAIT_MS;
    for (;;) {
      let created = false;
      try {
        mkdirSync(this.lockDir);
        created = true;
      } catch {
        try {
          if (this.now() - statSync(this.lockDir).mtimeMs > LOCK_STALE_MS) {
            // Rename before removing: of several waiters that found the same
            // stale lock, only one rename succeeds, so a lock another waiter
            // has just taken is not removed as well.
            const doomed = `${this.lockDir}.stale-${id}`;
            renameSync(this.lockDir, doomed);
            rmSync(doomed, { recursive: true, force: true });
            continue;
          }
        } catch {
          continue; // released between our mkdir and stat
        }
        if (this.now() > deadline) throw new Error(`Timed out waiting for ${this.lockDir}`);
        await sleep(200);
      }
      if (created) {
        try {
          writeFileSync(ownerFile, id);
        } catch (error) {
          rmSync(this.lockDir, { recursive: true, force: true });
          throw error;
        }
        break;
      }
    }
    try {
      return await fn(stillOwner);
    } finally {
      if (stillOwner()) rmSync(this.lockDir, { recursive: true, force: true });
    }
  }

  async connections(accessToken: string): Promise<Connection[]> {
    const res = await this.fetchImpl(CONNECTIONS_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
