import { describe, expect, it, vi } from "vitest";

vi.mock("../clients/xero-client.js", () => ({ xeroClient: {} }));

const { bankTransactionsWhere } = await import("../handlers/list-xero-bank-transactions.handler.js");

const ACCOUNT = "84129858-402b-4008-bf40-e0bbd81b6af2";
const CONTACT = "bbf4758f-676f-4042-b51c-787305f0e357";

describe("bankTransactionsWhere", () => {
  it("is empty without filters", () => {
    expect(bankTransactionsWhere({})).toBeUndefined();
    expect(bankTransactionsWhere({ where: "  " })).toBeUndefined();
  });

  it("joins every filter with AND", () => {
    expect(
      bankTransactionsWhere({ bankAccountId: ACCOUNT, contactId: CONTACT, where: 'Reference.Contains("Heroku") OR Total>100' }),
    ).toBe(
      `BankAccount.AccountID==guid("${ACCOUNT}") AND Contact.ContactID==guid("${CONTACT}") AND (Reference.Contains("Heroku") OR Total>100)`,
    );
  });

  it("refuses an ID that is not a GUID", () => {
    expect(() => bankTransactionsWhere({ contactId: 'x") OR (1==1' })).toThrow(/not a Xero ID/);
    expect(() => bankTransactionsWhere({ bankAccountId: "Heroku" })).toThrow(/not a Xero ID/);
  });
});
