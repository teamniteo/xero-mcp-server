import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../auth/token-file.js";
import {
  accessKey,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  pickTenant,
  refreshKey,
  REQUEST_TIMEOUT_MS,
  TokenManager,
} from "../auth/token-manager.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(now = () => 1_000_000) {
  const dir = mkdtempSync(join(tmpdir(), "xero-lock-"));
  dirs.push(dir);
  const store = new MemoryStore();
  store.set(refreshKey("cid"), "refresh-1");
  let n = 0;
  const fetchMock = vi.fn(async () => {
    n++;
    return new Response(
      JSON.stringify({ access_token: `access-${n}`, refresh_token: `refresh-${n + 1}`, expires_in: 1800 }),
      { status: 200 },
    );
  });
  const tm = new TokenManager("cid", store, fetchMock as unknown as typeof fetch, join(dir, "cid.lock"), now);
  return { store, fetchMock, tm };
}

describe("TokenManager", () => {
  it("refreshes, and writes the rotated refresh token back", async () => {
    const { store, fetchMock, tm } = setup();
    expect(await tm.getAccessToken()).toBe("access-1");
    expect(store.get(refreshKey("cid"))).toBe("refresh-2");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = String(init.body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=refresh-1");
    expect(body).not.toContain("client_secret");
  });

  it("reuses a cached access token until shortly before it expires", async () => {
    let t = 1_000_000;
    const { fetchMock, tm } = setup(() => t);
    await tm.getAccessToken();
    t += 1000 * 1000; // 1000 s of 1800 s
    expect(await tm.getAccessToken()).toBe("access-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    t += 700 * 1000; // inside the 120 s margin
    expect(await tm.getAccessToken()).toBe("access-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one refresh between concurrent calls", async () => {
    const { fetchMock, tm } = setup();
    const tokens = await Promise.all([tm.getAccessToken(), tm.getAccessToken(), tm.getAccessToken()]);
    expect(new Set(tokens)).toEqual(new Set(["access-1"]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("picks up a token another process refreshed while it waited", async () => {
    const { store, fetchMock, tm } = setup();
    store.set(accessKey("cid"), JSON.stringify({ token: "from-other", expiresAt: 1_000_000 + 1800_000 }));
    expect(await tm.getAccessToken()).toBe("from-other");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a login when there is no refresh token", async () => {
    const { store, tm } = setup();
    store.values.clear();
    await expect(tm.getAccessToken()).rejects.toThrow("xero-mcp-server login");
  });

  it("keeps the stored refresh token when Xero refuses", async () => {
    const { store, fetchMock, tm } = setup();
    fetchMock.mockResolvedValueOnce(new Response('{"error":"invalid_grant"}', { status: 400 }));
    await expect(tm.getAccessToken()).rejects.toThrow("invalid_grant");
    expect(store.get(refreshKey("cid"))).toBe("refresh-1");
  });
});

describe("TokenManager without repeated token file reads", () => {
  it("serves a valid token from memory", async () => {
    const { store, tm } = setup();
    const get = vi.spyOn(store, "get");
    await tm.getAccessToken();
    get.mockClear();
    expect(await tm.getAccessToken()).toBe("access-1");
    expect(await tm.getAccessToken()).toBe("access-1");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("TokenManager lock", () => {
  // Lock tests use the real clock: staleness is judged by the lock's mtime.
  function lockSetup() {
    const s = setup(Date.now);
    const lockDir = join(dirs[dirs.length - 1], "cid.lock");
    return { ...s, lockDir };
  }

  it("waits longer than a lock takes to go stale, and a live holder never keeps it that long", () => {
    expect(LOCK_WAIT_MS).toBeGreaterThan(LOCK_STALE_MS);
    expect(LOCK_STALE_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
  });

  it("takes over a lock left by a crashed process", async () => {
    const { tm, lockDir, fetchMock } = lockSetup();
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, "owner"), "crashed");
    const old = (Date.now() - LOCK_STALE_MS - 5000) / 1000;
    utimesSync(lockDir, old, old);
    expect(await tm.getAccessToken()).toBe("access-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(existsSync(lockDir)).toBe(false);
  });

  it("waits for a live holder to release the lock", async () => {
    const { tm, lockDir, store } = lockSetup();
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, "owner"), "other");
    setTimeout(() => {
      store.set(accessKey("cid"), JSON.stringify({ token: "from-other", expiresAt: Date.now() + 1800_000 }));
      rmSync(lockDir, { recursive: true, force: true });
    }, 300);
    // The first read misses; inside the lock it finds the other process's token.
    store.values.delete(accessKey("cid"));
    expect(await tm.getAccessToken()).toBe("from-other");
  });

  it("does not save tokens or remove the lock once another process took it over", async () => {
    const { tm, lockDir, store, fetchMock } = lockSetup();
    fetchMock.mockImplementationOnce(async () => {
      writeFileSync(join(lockDir, "owner"), "usurper");
      return new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 1800 }), { status: 200 });
    });
    await expect(tm.getAccessToken()).rejects.toThrow("Lost");
    expect(store.get(refreshKey("cid"))).toBe("refresh-1");
    expect(readFileSync(join(lockDir, "owner"), "utf8")).toBe("usurper");
  });

  it("aborts a token request that does not answer", async () => {
    const { tm, fetchMock, lockDir } = lockSetup();
    fetchMock.mockImplementationOnce(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(tm.getAccessToken()).rejects.toThrow("no answer within");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(existsSync(lockDir)).toBe(false);
  });
});

describe("TokenManager.exchangeCode", () => {
  it("exchanges the code with the PKCE verifier and stores both tokens", async () => {
    const { store, fetchMock, tm } = setup(Date.now);
    store.values.clear();
    expect(await tm.exchangeCode("the-code", "the-verifier", "http://localhost:8977/callback")).toBe("access-1");
    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain("grant_type=authorization_code");
    expect(body).toContain("code_verifier=the-verifier");
    expect(body).toContain("redirect_uri=http%3A%2F%2Flocalhost%3A8977%2Fcallback");
    expect(store.get(refreshKey("cid"))).toBe("refresh-2");
  });

  it("refuses a response without a refresh token", async () => {
    const { fetchMock, tm } = setup(Date.now);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "a", expires_in: 1800 }), { status: 200 }));
    await expect(tm.exchangeCode("c", "v", "http://localhost:8977/callback")).rejects.toThrow("offline_access");
  });
});

describe("pickTenant", () => {
  const conns = [
    { tenantId: "1", tenantName: "Niteo", tenantType: "ORGANISATION" },
    { tenantId: "2", tenantName: "SCPS", tenantType: "ORGANISATION" },
    { tenantId: "3", tenantName: "Niteo Practice", tenantType: "PRACTICE" },
  ];
  it("matches the exact name, not the first org", () => {
    expect(pickTenant(conns, "SCPS").tenantId).toBe("2");
  });
  it("refuses a name that is not connected, listing what is", () => {
    expect(() => pickTenant(conns, "Mayet")).toThrow('Connected: "Niteo", "SCPS"');
  });
  it("does not match on a prefix or case", () => {
    expect(() => pickTenant(conns, "niteo")).toThrow("not connected");
  });
  it("refuses duplicates rather than guessing", () => {
    expect(() => pickTenant([...conns, { ...conns[0], tenantId: "9" }], "Niteo")).toThrow("refusing to guess");
  });
});
