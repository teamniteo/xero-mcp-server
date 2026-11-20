import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../clients/xero-client.js", () => ({ xeroClient: {} }));
const { authorizeUrl, DEFAULT_SCOPES, loopbackHosts } = await import("../auth/login.js");
const { resolveAttachmentPath } = await import("../handlers/create-xero-attachment.handler.js");

describe("authorizeUrl", () => {
  it("joins scopes with %20, never +", () => {
    const url = authorizeUrl({ clientId: "c", redirectUri: "http://localhost:8977/callback", scopes: ["offline_access", "accounting.invoices"], state: "s", challenge: "x" });
    expect(url).toContain("scope=offline_access%20accounting.invoices");
    expect(url).not.toContain("+");
    expect(url).toContain("code_challenge_method=S256");
  });

  it("asks for no payment writes and no payroll", () => {
    expect(DEFAULT_SCOPES).not.toContain("accounting.payments");
    expect(DEFAULT_SCOPES.some((s) => s.startsWith("payroll"))).toBe(false);
    expect(DEFAULT_SCOPES).toContain("offline_access");
  });
});

describe("resolveAttachmentPath", () => {
  const root = mkdtempSync(join(tmpdir(), "attach-"));
  const inside = join(root, "data", "slip.pdf");
  mkdirSync(join(root, "data"));
  writeFileSync(inside, "%PDF-1.4");
  const outsideDir = mkdtempSync(join(tmpdir(), "outside-"));
  const outside = join(outsideDir, "secret.txt");
  writeFileSync(outside, "nope");
  symlinkSync(outside, join(root, "data", "link.txt"));

  it("accepts a file under the root", () => {
    expect(resolveAttachmentPath(inside, root)).toContain("slip.pdf");
  });
  it("refuses files outside the root, including through ../ and symlinks", () => {
    expect(() => resolveAttachmentPath(outside, root)).toThrow("outside XERO_ATTACHMENT_ROOT");
    expect(() => resolveAttachmentPath(join(root, "data", "..", "..", outsideDir.split("/").pop()!, "secret.txt"), root)).toThrow("outside");
    expect(() => resolveAttachmentPath(join(root, "data", "link.txt"), root)).toThrow("outside");
  });
  it("is off when no root is configured", () => {
    expect(() => resolveAttachmentPath(inside, "")).toThrow("attachments are disabled");
  });
  it("cleans up", () => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });
});

describe("loopbackHosts", () => {
  it("listens on both loopback addresses for localhost", () => {
    expect(loopbackHosts("localhost")).toEqual(["127.0.0.1", "::1"]);
  });
  it("listens on just the address given", () => {
    expect(loopbackHosts("127.0.0.1")).toEqual(["127.0.0.1"]);
    expect(loopbackHosts("[::1]")).toEqual(["::1"]);
  });
  it("refuses a redirect URI that is not loopback", () => {
    expect(() => loopbackHosts("example.com")).toThrow("must point at localhost");
  });
});
