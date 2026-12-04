import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getBankTransactions = vi.fn();
const getManualJournal = vi.fn();
const getInvoices = vi.fn();
vi.mock("../clients/xero-client.js", () => ({
  xeroClient: { tenantId: "t", accountingApi: { getBankTransactions, getManualJournal, getInvoices } },
}));

const wm = await import("../helpers/write-mode.js");

describe("write mode", () => {
  beforeEach(() => {
    vi.stubEnv("XERO_AUTH", "pkce");
    vi.stubEnv("XERO_WRITE_MODE", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("defaults to restricted with PKCE auth, full otherwise", () => {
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

  describe("invoice duplicates", () => {
    const inv = {
      type: "ACCREC" as never,
      contactId: CON,
      date: "2026-11-25",
      currencyCode: "USD",
      lineItems: [{ quantity: 1, unitAmount: 15304.77, taxType: "NONE" }],
    };

    it("builds Xero's where clause, refusing ids that are not GUIDs", async () => {
      expect(wm.invoiceDuplicateWhereClause(inv)).toBe(
        `Contact.ContactID==guid("${CON}") && Date==DateTime(2026,11,25) && Status!="DELETED" && Status!="VOIDED"`,
      );
      await expect(wm.assertNoDuplicateInvoice({ ...inv, contactId: "nope" })).rejects.toThrow("not a Xero contact ID");
      expect(getInvoices).not.toHaveBeenCalled();
    });

    it("needs an explicit date and currency", async () => {
      await expect(wm.assertNoDuplicateInvoice({ ...inv, date: "" })).rejects.toThrow("explicit date");
      await expect(wm.assertNoDuplicateInvoice({ ...inv, currencyCode: "" })).rejects.toThrow("explicit currencyCode");
      expect(getInvoices).not.toHaveBeenCalled();
    });

    it("refuses a second invoice with the same contact, date, currency and amount", async () => {
      getInvoices.mockResolvedValueOnce({
        body: { invoices: [{ invoiceNumber: "INV-1037", type: "ACCREC", currencyCode: "USD", subTotal: 15304.77, lineItems: [{ taxType: "NONE", lineAmount: 15304.77 }] }] },
      });
      await expect(wm.assertNoDuplicateInvoice(inv)).rejects.toThrow("already exists (INV-1037)");
    });

    it.each([
      ["SUP-102", "SUP-101", false],
      ["SUP-101", "SUP-101", true],
      [undefined, "SUP-101", true],
      ["SUP-101", undefined, true],
    ] as const)("compares incoming supplier number %s with stored number %s", async (incoming, stored, duplicate) => {
      getInvoices.mockResolvedValueOnce({ body: { invoices: [{
        type: "ACCPAY", currencyCode: "USD", invoiceNumber: stored, subTotal: 15304.77,
        lineItems: [{ lineAmount: 15304.77, taxType: "NONE" }],
      }] } });
      const result = wm.assertNoDuplicateInvoice({ ...inv, type: "ACCPAY" as never, supplierInvoiceNumber: incoming });
      if (duplicate) await expect(result).rejects.toThrow("already exists");
      else await expect(result).resolves.toBeUndefined();
    });

    it("allows an invoice with the same subtotal but different tax treatment", async () => {
      getInvoices.mockResolvedValueOnce({ body: { invoices: [{
        type: "ACCREC", currencyCode: "USD", subTotal: 15304.77,
        lineItems: [{ taxType: "OUTPUT", lineAmount: 15304.77, taxAmount: 3060.95 }],
      }] } });
      await expect(wm.assertNoDuplicateInvoice(inv)).resolves.toBeUndefined();
    });

    it("matches an inclusive invoice when net amounts and tax codes agree", async () => {
      getInvoices.mockResolvedValueOnce({ body: { invoices: [{
        type: "ACCREC", currencyCode: "USD", subTotal: 100, invoiceNumber: "INV-TAX",
        lineAmountTypes: "Inclusive",
        lineItems: [{ taxType: "OUTPUT", lineAmount: 120, taxAmount: 20 }],
      }] } });
      await expect(wm.assertNoDuplicateInvoice({
        ...inv, lineItems: [{ quantity: 1, unitAmount: 100, taxType: "OUTPUT" }],
      })).rejects.toThrow("already exists (INV-TAX)");
    });

    it("preserves taxable line boundaries and ignores line order", async () => {
      const amounts = [25.06, 25.61, 25.63];
      const existing = { type: "ACCREC", currencyCode: "USD", invoiceNumber: "INV-TAX",
        subTotal: 76.30, total: 87.74, lineItems: amounts.map(lineAmount => ({ lineAmount, taxType: "OUTPUT" })) };
      const incoming = (values: number[]) => ({
        ...inv, lineItems: values.map(unitAmount => ({ quantity: 1, unitAmount, taxType: "OUTPUT" })),
      });
      getInvoices.mockResolvedValue({ body: { invoices: [existing] } });
      await expect(wm.assertNoDuplicateInvoice(incoming([76.30]))).resolves.toBeUndefined();
      await expect(wm.assertNoDuplicateInvoice(incoming([25.63, 25.06, 25.61]))).rejects.toThrow("INV-TAX");
    });

    it("checks a second page when the first is full", async () => {
      getInvoices.mockResolvedValueOnce({ body: { invoices: Array(1000).fill({ type: "ACCPAY" }) } });
      getInvoices.mockResolvedValueOnce({ body: { invoices: [{
        type: "ACCREC", currencyCode: "USD", subTotal: 15304.77, invoiceNumber: "INV-1001",
        lineItems: [{ taxType: "NONE", lineAmount: 15304.77 }],
      }] } });
      await expect(wm.assertNoDuplicateInvoice(inv)).rejects.toThrow("INV-1001");
      expect(getInvoices.mock.calls.map(args => args[8])).toEqual([1, 2]);
    });

    it("lets the same day's invoice in the other currency through", async () => {
      getInvoices.mockResolvedValueOnce({
        body: { invoices: [{ invoiceNumber: "INV-1038", type: "ACCREC", currencyCode: "EUR", subTotal: 2204.35 }] },
      });
      await expect(wm.assertNoDuplicateInvoice(inv)).resolves.toBeUndefined();
      getInvoices.mockResolvedValueOnce({
        body: { invoices: [{ invoiceNumber: "INV-9", type: "ACCREC", currencyCode: "EUR", subTotal: 15304.77 }] },
      });
      await expect(wm.assertNoDuplicateInvoice(inv)).resolves.toBeUndefined();
    });

    it("does not check in full mode", async () => {
      vi.stubEnv("XERO_WRITE_MODE", "full");
      await expect(wm.assertNoDuplicateInvoice({ ...inv, date: "" })).resolves.toBeUndefined();
      expect(getInvoices).not.toHaveBeenCalled();
    });
  });
});
