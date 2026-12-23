import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../clients/xero-client.js", () => ({ xeroClient: {} }));
const { registeredToolNames } = await import("../tools/tool-factory.js");

describe("registered tools", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("restricted mode registers no payment, payroll write or credit-note tools", () => {
    vi.stubEnv("XERO_WRITE_MODE", "restricted");
    const names = registeredToolNames();
    for (const t of ["create-bank-transaction", "create-manual-journal", "create-attachment", "list-bank-accounts", "get-bank-summary", "list-payments"]) {
      expect(names).toContain(t);
    }
    for (const t of ["create-payment", "create-credit-note", "update-credit-note", "create-quote", "update-contact", "create-timesheet", "approve-timesheet", "delete-timesheet", "create-item", "approve-invoice"]) {
      expect(names).not.toContain(t);
    }
  });

  it("full mode keeps every upstream tool", () => {
    vi.stubEnv("XERO_WRITE_MODE", "full");
    expect(registeredToolNames()).toContain("create-payment");
    expect(registeredToolNames()).toContain("approve-invoice");
  });
});
