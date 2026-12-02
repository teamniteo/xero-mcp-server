import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileStore } from "../auth/token-file.js";

describe("FileStore", () => {
  let dir: string;
  const file = () => join(dir, "sub", "tokens.json");
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), "token-file-"));
    return new FileStore(file());
  };

  it("has no value before the file exists", () => {
    expect(fresh().get("cid:refresh")).toBeNull();
  });

  it("keeps every value and only its owner can read the file", () => {
    const store = fresh();
    store.set("cid:refresh", "r1");
    store.set("cid:access", "a1");
    store.set("cid:refresh", "r2");
    expect([store.get("cid:refresh"), store.get("cid:access")]).toEqual(["r2", "a1"]);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ "cid:refresh": "r2", "cid:access": "a1" });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("refuses a corrupt file rather than reading it as no login", () => {
    const store = fresh();
    store.set("cid:refresh", "r1");
    writeFileSync(file(), "{not json");
    expect(() => store.get("cid:refresh")).toThrow("is not valid JSON");
  });
});
