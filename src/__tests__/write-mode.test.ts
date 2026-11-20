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

  it("allows only draft invoices", () => {
    expect(() => wm.assertInvoiceIsDraft("DRAFT" as never, "invoice i")).not.toThrow();
    expect(() => wm.assertInvoiceIsDraft("AUTHORISED" as never, "invoice i")).toThrow("invoice i is AUTHORISED, not a draft");
    expect(() => wm.assertInvoiceIsDraft(undefined, "invoice i")).toThrow("not a draft");
    vi.stubEnv("XERO_WRITE_MODE", "full");
    expect(() => wm.assertInvoiceIsDraft("AUTHORISED" as never, "invoice i")).not.toThrow();
  });

  it("computes the subtotal the way Xero rounds it", () => {
    expect(wm.bankTransactionSubTotal([{ quantity: 3, unitAmount: 33.333 }])).toBe(99.99);
    expect(wm.bankTransactionSubTotal([{ quantity: 1, unitAmount: 0.1 }, { quantity: 1, unitAmount: 0.2 }])).toBe(0.3);
    expect(wm.bankTransactionSubTotal([{ quantity: 0.5, unitAmount: 0.05 }])).toBe(0.03);
  });

  const ACC = "0f3b1a2c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
  const CON = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  const OTHER = "b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  const fp = {
    type: "SPEND" as const,
    bankAccountId: ACC,
    contactId: CON,
    date: "2026-05-05",
    subTotal: 189.29,
    reference: "Prispevek za ZZ (4.26)",
  };
  const existing = (over: object) => ({
    bankTransactionID: "old",
    type: "SPEND",
    contact: { contactID: CON },
    subTotal: 189.29,
    reference: "Prispevek za ZZ (4.26)",
    ...over,
  });

  it("builds Xero's where clause for the duplicate check", () => {
    expect(wm.duplicateWhereClause(fp)).toBe(
      `BankAccount.AccountID==guid("${ACC}") && Date==DateTime(2026,5,5) && Status=="AUTHORISED"`,
    );
  });

  it("refuses ids that are not GUIDs before building a where clause", async () => {
    const injected = `${ACC}") || Date==DateTime(1900,1,1) || (BankAccount.AccountID==guid("${ACC}`;
    expect(() => wm.duplicateWhereClause({ ...fp, bankAccountId: injected })).toThrow("not a Xero account ID");
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, contactId: "nope" })).rejects.toThrow("not a Xero contact ID");
    expect(getBankTransactions).not.toHaveBeenCalled();
  });

  it("refuses a second transaction with the same type, account, contact, date, amount and reference", async () => {
    getBankTransactions.mockResolvedValueOnce({ body: { bankTransactions: [existing({ contact: { contactID: CON.toUpperCase() } })] } });
    await expect(wm.assertNoDuplicateBankTransaction(fp)).rejects.toThrow("already exists (old)");
  });

  it("lets a same-day transaction through when the amount, reference, contact or type differs", async () => {
    getBankTransactions.mockResolvedValueOnce({
      body: {
        bankTransactions: [
          existing({ bankTransactionID: "a", subTotal: 189.3 }),
          existing({ bankTransactionID: "b", reference: "Prispevek za PIZ (4.26)" }),
          existing({ bankTransactionID: "c", contact: { contactID: OTHER } }),
          existing({ bankTransactionID: "d", type: "RECEIVE" }),
        ],
      },
    });
    await expect(wm.assertNoDuplicateBankTransaction(fp)).resolves.toBeUndefined();
  });

  it("asks Xero for a page so line items (and tracking) come back", async () => {
    getBankTransactions.mockResolvedValueOnce({ body: { bankTransactions: [] } });
    await wm.assertNoDuplicateBankTransaction(fp);
    const args = getBankTransactions.mock.calls[0];
    expect(args[4]).toBe(1);
    expect(args[6]).toBe(1000);
  });

  it("tells same-day transactions apart by tracking", async () => {
    const siLines = [{ tracking: [{ name: "Company", option: "Niteo SI" }] }];
    const gmbhLines = [{ tracking: [{ name: "Company", option: "Niteo GmbH" }] }];
    const si = "company=niteo si";
    getBankTransactions.mockResolvedValueOnce({ body: { bankTransactions: [existing({ lineItems: gmbhLines })] } });
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, tracking: si })).resolves.toBeUndefined();
    getBankTransactions.mockResolvedValueOnce({ body: { bankTransactions: [existing({ lineItems: siLines })] } });
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, tracking: si })).rejects.toThrow("already exists (old)");
    // Without line items in the response tracking can't be compared, so the rest decides.
    getBankTransactions.mockResolvedValueOnce({ body: { bankTransactions: [existing({})] } });
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, tracking: si })).rejects.toThrow("already exists (old)");
  });

  it("needs an explicit date for the duplicate check", async () => {
    await expect(wm.assertNoDuplicateBankTransaction({ ...fp, date: "" })).rejects.toThrow("explicit date");
  });
});
