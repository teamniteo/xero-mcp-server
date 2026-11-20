import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getBankTransactions = vi.fn();
const getManualJournal = vi.fn();
vi.mock("../clients/xero-client.js", () => ({
  xeroClient: { tenantId: "t", accountingApi: { getBankTransactions, getManualJournal } },
}));

const wm = await import("../helpers/write-mode.js");

describe("write mode", () => {
  beforeEach(() => {
    vi.stubEnv("XERO_AUTH", "keychain");
    vi.stubEnv("XERO_WRITE_MODE", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("defaults to restricted with keychain auth, full otherwise", () => {
    expect(wm.writeMode()).toBe("restricted");
    vi.stubEnv("XERO_AUTH", "");
    expect(wm.writeMode()).toBe("full");
  });

  it("refuses an unknown mode", () => {
    vi.stubEnv("XERO_WRITE_MODE", "drafts");
    expect(() => wm.writeMode()).toThrow('must be "full" or "restricted"');
  });

  it("allows reads, and only allowlisted writes", () => {
    expect(wm.isToolAllowed("list-payments", "read")).toBe(true);
    expect(wm.isToolAllowed("create-bank-transaction", "write")).toBe(true);
    for (const t of ["create-payment", "create-credit-note", "update-contact", "approve-timesheet", "delete-timesheet", "some-new-upstream-tool"]) {
      expect(wm.isToolAllowed(t, "write")).toBe(false);
    }
    vi.stubEnv("XERO_WRITE_MODE", "full");
    expect(wm.isToolAllowed("create-payment", "write")).toBe(true);
  });

  it("forces manual journals to drafts", () => {
    expect(wm.draftOnlyStatus(undefined)).toBe("DRAFT");
    expect(wm.draftOnlyStatus("DRAFT" as never)).toBe("DRAFT");
    expect(() => wm.draftOnlyStatus("POSTED" as never)).toThrow("only be drafts");
  });

  it("refuses edits to a journal that is not a draft", async () => {
    getManualJournal.mockResolvedValueOnce({ body: { manualJournals: [{ status: "POSTED" }] } });
    await expect(wm.assertManualJournalIsDraft("mj")).rejects.toThrow("is POSTED, not a draft");
    getManualJournal.mockResolvedValueOnce({ body: { manualJournals: [{ status: "DRAFT" }] } });
    await expect(wm.assertManualJournalIsDraft("mj")).resolves.toBeUndefined();
  });

  it("refuses edits to a reconciled bank transaction", () => {
    expect(() => wm.assertNotReconciled({ bankTransactionID: "b", isReconciled: true } as never)).toThrow("is reconciled");
    expect(() => wm.assertNotReconciled({ bankTransactionID: "b", isReconciled: false } as never)).not.toThrow();
  });

  it("requires an idempotency key", () => {
    expect(() => wm.requireIdempotencyKey(undefined)).toThrow("needs an idempotencyKey");
    expect(() => wm.requireIdempotencyKey("short")).toThrow("needs an idempotencyKey");
    expect(wm.requireIdempotencyKey("  sepa:file:SI0052  ")).toBe("sepa:file:SI0052");
  });

  const fp = { bankAccountId: "acc-1", date: "2026-05-05", subTotal: 189.29, reference: "Prispevek za ZZ (4.26)" };

  it("builds Xero's where clause for the duplicate check", () => {
    expect(wm.duplicateWhereClause(fp)).toBe(
      'BankAccount.AccountID==guid("acc-1") && Date==DateTime(2026,5,5) && Status=="AUTHORISED"',
    );
  });

  it("refuses a second transaction with the same account, date, amount and reference", async () => {
    getBankTransactions.mockResolvedValueOnce({
      body: { bankTransactions: [{ bankTransactionID: "old", subTotal: 189.29, reference: "Prispevek za ZZ (4.26)" }] },
    });
    await expect(wm.assertNoDuplicateBankTransaction(fp)).rejects.toThrow("already exists (old)");
  });

  it("lets a same-day transaction with another amount or reference through", async () => {
    getBankTransactions.mockResolvedValueOnce({
      body: {
        bankTransactions: [
          { bankTransactionID: "a", subTotal: 189.3, reference: "Prispevek za ZZ (4.26)" },
          { bankTransactionID: "b", subTotal: 189.29, reference: "Prispevek za PIZ (4.26)" },
        ],
      },
    });
    await expect(wm.assertNoDuplicateBankTransaction(fp)).resolves.toBeUndefined();
  });

  it("needs an explicit date for the duplicate check", async () => {
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, date: "" })).rejects.toThrow("explicit date");
  });
});
