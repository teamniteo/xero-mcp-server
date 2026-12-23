import { afterEach, describe, expect, it, vi } from "vitest";

const getShortCode = vi.fn();
const getInvoice = vi.fn();
const updateInvoice = vi.fn();
vi.mock("../clients/xero-client.js", () => ({
  xeroClient: { tenantId: "t", getShortCode, authenticate: vi.fn(), accountingApi: { getInvoice, updateInvoice } },
}));

const { approveXeroInvoice } = await import("../handlers/approve-xero-invoice.handler.js");

const { default: ApproveInvoiceTool } = await import("../tools/niteo/approve-invoice.tool.js");
async function approve() {
  const { content, isError } = await ApproveInvoiceTool().handler(
    { invoiceId: "i" },
    { signal: new AbortController().signal, requestId: 1, sendNotification: vi.fn(), sendRequest: vi.fn() },
  );
  return { isError, text: content.find((item) => item.type === "text")?.text };
}

const invoices = (status: string) => ({ body: { invoices: [{ invoiceID: "i", status }] } });

describe("approve invoice", () => {
  afterEach(() => vi.clearAllMocks());

  it.each(["DRAFT", "SUBMITTED"])("approves a %s invoice and changes nothing else", async (status) => {
    getInvoice.mockResolvedValueOnce(invoices(status));
    updateInvoice.mockResolvedValueOnce(invoices("AUTHORISED"));

    const res = await approveXeroInvoice("i");

    expect(res.isError).toBe(false);
    expect(updateInvoice.mock.calls[0].slice(0, 3)).toEqual(["t", "i", { invoices: [{ status: "AUTHORISED" }] }]);
  });

  it.each(["AUTHORISED", "PAID", "VOIDED", "DELETED", undefined])("leaves a %s invoice alone", async (status) => {
    getInvoice.mockResolvedValueOnce(invoices(status as string));

    const res = await approveXeroInvoice("i");

    expect(res.error).toContain("not a draft or awaiting approval");
    expect(updateInvoice).not.toHaveBeenCalled();
  });

  it("reports an invoice Xero did not approve", async () => {
    getInvoice.mockResolvedValueOnce(invoices("DRAFT"));
    updateInvoice.mockResolvedValueOnce(invoices("DRAFT"));

    const res = await approveXeroInvoice("i");

    expect(res.error).toContain("Invoice approval failed");
  });

  it("reports approval even when the invoice link is unavailable", async () => {
    getInvoice.mockResolvedValueOnce(invoices("DRAFT"));
    updateInvoice.mockResolvedValueOnce(invoices("AUTHORISED"));
    getShortCode.mockRejectedValueOnce(new Error("timeout"));

    const res = await approve();

    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("Status: AUTHORISED");
    expect(res.text).not.toContain("Link to view");
  });

  it("marks a rejected approval as an MCP error", async () => {
    getInvoice.mockResolvedValueOnce(invoices("VOIDED"));

    const res = await approve();

    expect(res.isError).toBe(true);
    expect(res.text).toContain("VOIDED");
  });
});
