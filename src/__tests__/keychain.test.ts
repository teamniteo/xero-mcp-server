import { afterEach, describe, expect, it, vi } from "vitest";

const execFileSync = vi.fn();
vi.mock("node:child_process", () => ({ execFileSync }));
const { KeychainStore } = await import("../auth/keychain.js");

const failure = (status: number, stderr: string) =>
  Object.assign(new Error(`Command failed: security`), { status, stderr });

describe("KeychainStore.get", () => {
  afterEach(() => execFileSync.mockReset());

  it("returns the value", () => {
    execFileSync.mockReturnValueOnce("secret\n");
    expect(new KeychainStore().get("cid:refresh")).toBe("secret");
  });

  it("returns null only when the item does not exist", () => {
    execFileSync.mockImplementationOnce(() => {
      throw failure(44, "The specified item could not be found in the keychain.");
    });
    expect(new KeychainStore().get("cid:refresh")).toBeNull();
  });

  it("raises any other failure as itself", () => {
    execFileSync.mockImplementationOnce(() => {
      throw failure(36, "User interaction is not allowed.");
    });
    expect(() => new KeychainStore().get("cid:refresh")).toThrow(
      'Could not read "cid:refresh" from the Keychain: User interaction is not allowed.',
    );
  });
});
