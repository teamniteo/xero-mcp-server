import { BankTransaction, Invoice, LineAmountTypes, ManualJournal } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { getClientHeaders } from "./get-client-headers.js";
import { trackingSignature } from "./line-item-tracking.js";

// XERO_WRITE_MODE=restricted limits what this server can change in Xero to
// what a bookkeeper's assistant may do without posting anything final:
//
//   - spend/receive money transactions, created unreconciled and never
//     marked reconciled, each with an idempotency key, never twice
//   - edits to bank transactions only while they are unreconciled
//   - invoices and manual journals only as drafts, edited only as drafts
//   - new contacts, and attachments
//
// Everything else that writes (payments, credit notes, quotes, items,
// tracking, payroll, contact edits) is not registered at all. The list is an
// allowlist, so a write tool added upstream stays off until it is reviewed.
//
// With XERO_AUTH=pkce the mode defaults to restricted; "full" restores
// upstream behaviour. Any other value refuses to start.
export type WriteMode = "full" | "restricted";

export function writeMode(): WriteMode {
  const v = process.env.XERO_WRITE_MODE;
  if (v === undefined || v === "") {
    return process.env.XERO_AUTH === "pkce" ? "restricted" : "full";
  }
  if (v !== "full" && v !== "restricted") {
    throw new Error(`XERO_WRITE_MODE must be "full" or "restricted", not "${v}"`);
  }
  return v;
}

export const isRestricted = () => writeMode() === "restricted";

export const RESTRICTED_WRITE_TOOLS = new Set([
  "create-bank-transaction",
  "update-bank-transaction",
  "create-invoice",
  "update-invoice",
  "create-manual-journal",
  "update-manual-journal",
  "create-contact",
  "create-attachment",
]);

export type ToolGroup = "read" | "write";

export function isToolAllowed(name: string, group: ToolGroup): boolean {
  if (group === "read" || !isRestricted()) return true;
  return RESTRICTED_WRITE_TOOLS.has(name);
}

export class RestrictedModeError extends Error {
  constructor(message: string) {
    super(`Refused by XERO_WRITE_MODE=restricted: ${message}`);
  }
}

// Manual journals: only DRAFT may be requested; anything unset becomes DRAFT.
export function draftOnlyStatus(
  status: ManualJournal.StatusEnum | undefined,
): ManualJournal.StatusEnum | undefined {
  if (!isRestricted()) return status;
  if (status !== undefined && status !== ManualJournal.StatusEnum.DRAFT) {
    throw new RestrictedModeError(`manual journals can only be drafts, not ${status}`);
  }
  return ManualJournal.StatusEnum.DRAFT;
}

export async function assertManualJournalIsDraft(manualJournalID: string): Promise<void> {
  if (!isRestricted()) return;
  const res = await xeroClient.accountingApi.getManualJournal(
    xeroClient.tenantId,
    manualJournalID,
    getClientHeaders(),
  );
  const status = res.body.manualJournals?.[0]?.status;
  if (status !== ManualJournal.StatusEnum.DRAFT) {
    throw new RestrictedModeError(`manual journal ${manualJournalID} is ${status ?? "missing"}, not a draft`);
  }
}

export function assertNotReconciled(existing: BankTransaction): void {
  if (isRestricted() && existing.isReconciled) {
    throw new RestrictedModeError(
      `bank transaction ${existing.bankTransactionID} is reconciled; unreconcile it in Xero first`,
    );
  }
}

export function requireIdempotencyKey(key: string | undefined): string | undefined {
  if (!isRestricted()) return key;
  if (!key || key.trim().length < 8) {
    throw new RestrictedModeError(
      "this write needs an idempotencyKey (at least 8 characters) derived from the source document and line",
    );
  }
  return key.trim();
}

// Invoices: only drafts may be created, and only drafts edited. The upstream
// handlers do this today; checking here keeps it true if they change.
export function assertInvoiceIsDraft(status: Invoice.StatusEnum | undefined, what: string): void {
  if (isRestricted() && status !== Invoice.StatusEnum.DRAFT) {
    throw new RestrictedModeError(`${what} is ${status ?? "missing a status"}, not a draft`);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// The subtotal as Xero stores it with unitdp unset: each unit amount rounded
// to 2 decimals, each line amount rounded, then summed.
export function bankTransactionSubTotal(lines: { quantity: number; unitAmount: number }[]): number {
  return round2(lines.reduce((s, l) => s + round2(l.quantity * round2(l.unitAmount)), 0));
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BankTransactionFingerprint {
  type: "SPEND" | "RECEIVE";
  bankAccountId: string;
  contactId: string;
  date: string; // YYYY-MM-DD
  subTotal: number;
  reference?: string;
  tracking?: string; // trackingSignature of the lines
}

// Xero's where-clause GUID and date syntax. The account ID goes into the
// clause verbatim, so it must be a GUID.
export function duplicateWhereClause(f: BankTransactionFingerprint): string {
  if (!GUID.test(f.bankAccountId)) {
    throw new RestrictedModeError(`bankAccountId "${f.bankAccountId}" is not a Xero account ID (GUID)`);
  }
  const [y, m, d] = f.date.split("-").map(Number);
  return `BankAccount.AccountID==guid("${f.bankAccountId}") && Date==DateTime(${y},${m},${d}) && Status=="AUTHORISED"`;
}

export function isDuplicate(existing: BankTransaction, f: BankTransactionFingerprint): boolean {
  return (
    String(existing.type ?? "") === f.type &&
    (existing.contact?.contactID ?? "").toLowerCase() === f.contactId.toLowerCase() &&
    round2(Number(existing.subTotal ?? Number.NaN)) === round2(f.subTotal) &&
    (existing.reference ?? "") === (f.reference ?? "") &&
    // Only when Xero returned the lines; without them tracking can't be told apart.
    (existing.lineItems === undefined || trackingSignature(existing.lineItems) === (f.tracking ?? ""))
  );
}

// Refuse a second transaction with the same type, bank account, contact,
// date, amount, reference and tracking. The idempotency key only protects a retry
// within Xero's key window; this catches the same payload sent again days
// later.
export async function assertNoDuplicateBankTransaction(f: BankTransactionFingerprint): Promise<void> {
  if (!isRestricted()) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
    throw new RestrictedModeError("create-bank-transaction needs an explicit date (YYYY-MM-DD)");
  }
  if (!GUID.test(f.contactId)) {
    throw new RestrictedModeError(`contactId "${f.contactId}" is not a Xero contact ID (GUID)`);
  }
  const res = await xeroClient.accountingApi.getBankTransactions(
    xeroClient.tenantId,
    undefined,
    duplicateWhereClause(f),
    undefined, // order
    1, // page: Xero returns line items (and so tracking) only on paged requests
    undefined, // unitdp
    1000, // pageSize
    undefined, // references
    getClientHeaders(),
  );
  const dup = (res.body.bankTransactions ?? []).find((t) => isDuplicate(t, f));
  if (dup) {
    throw new RestrictedModeError(
      `a ${f.type} bank transaction with this account, contact, date, amount, reference and tracking already exists (${dup.bankTransactionID})`,
    );
  }
}

export interface InvoiceFingerprint {
  supplierInvoiceNumber?: string;
  type: Invoice.TypeEnum;
  contactId: string;
  date: string; // YYYY-MM-DD
  currencyCode: string;
  lineItems: { quantity: number; unitAmount: number; taxType: string }[];
}

export function invoiceDuplicateWhereClause(f: InvoiceFingerprint): string {
  if (!GUID.test(f.contactId)) {
    throw new RestrictedModeError(`contactId "${f.contactId}" is not a Xero contact ID (GUID)`);
  }
  const [y, m, d] = f.date.split("-").map(Number);
  return `Contact.ContactID==guid("${f.contactId}") && Date==DateTime(${y},${m},${d}) && Status!="DELETED" && Status!="VOIDED"`;
}

// Xero rounds tax on each taxable line. Only NONE lines can be combined
// without changing the amount payable through per-line tax rounding.
function taxSignature(lines: { taxType: string; amount: number }[]): string {
  let untaxedCents = 0;
  const taxableLines: string[] = [];
  for (const { taxType, amount } of lines) {
    const cents = Math.round(amount * 100);
    if (taxType === "NONE") untaxedCents += cents;
    else taxableLines.push(JSON.stringify([taxType, cents]));
  }
  return JSON.stringify([untaxedCents, taxableLines.sort()]);
}

export function isDuplicateInvoice(existing: Invoice, f: InvoiceFingerprint): boolean {
  if (
    String(existing.type) !== String(f.type) ||
    String(existing.currencyCode) !== f.currencyCode ||
    existing.subTotal !== bankTransactionSubTotal(f.lineItems)
  ) return false;

  if (
    f.type === Invoice.TypeEnum.ACCPAY &&
    f.supplierInvoiceNumber?.trim() && existing.invoiceNumber?.trim() &&
    existing.invoiceNumber.trim() !== f.supplierInvoiceNumber.trim()
  ) return false;

  if (!existing.lineItems?.length) {
    throw new RestrictedModeError("cannot compare tax on the existing invoice without its line items");
  }
  const taxableLines = [];
  for (const line of existing.lineItems) {
    if (line.lineAmount === undefined && line.quantity === undefined) continue; // Description-only line
    if (line.lineAmount === undefined || !line.taxType) {
      throw new RestrictedModeError("cannot compare tax on an incomplete invoice line");
    }
    const taxIncluded = existing.lineAmountTypes === LineAmountTypes.Inclusive ? line.taxAmount ?? 0 : 0;
    taxableLines.push({ taxType: line.taxType, amount: line.lineAmount - taxIncluded });
  }
  const actual = taxSignature(taxableLines);
  const expected = taxSignature(f.lineItems.map(line => ({
    taxType: line.taxType,
    amount: bankTransactionSubTotal([line]),
  })));
  return actual === expected;
}

// Refuse a second invoice to the same contact on the same date, in the same
// currency and for the same amount, unless it is deleted or voided. The
// reference is left out on purpose: invoices made by hand carry none, and those
// are the duplicates this has to catch. Same reason as for
// bank transactions: the idempotency key only covers a retry within Xero's
// key window.
export async function assertNoDuplicateInvoice(f: InvoiceFingerprint): Promise<void> {
  if (!isRestricted()) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
    throw new RestrictedModeError("create-invoice needs an explicit date (YYYY-MM-DD)");
  }
  if (!/^[A-Z]{3}$/.test(f.currencyCode)) {
    throw new RestrictedModeError("create-invoice needs an explicit currencyCode (e.g. EUR)");
  }
  const pageSize = 1000;
  for (let page = 1; ; page++) {
    const res = await xeroClient.accountingApi.getInvoices(
      xeroClient.tenantId,
      undefined, // ifModifiedSince
      invoiceDuplicateWhereClause(f),
      undefined, // order
      undefined, // iDs
      undefined, // invoiceNumbers
      undefined, // contactIDs
      undefined, // statuses
      page,
      undefined, // includeArchived
      undefined, // createdByMyApp
      undefined, // unitdp
      undefined, // summaryOnly: a summary may leave out SubTotal, which the match needs
      pageSize,
      undefined, // searchTerm
      getClientHeaders(),
    );
    const invoices = res.body.invoices ?? [];
    const dup = invoices.find((i) => isDuplicateInvoice(i, f));
    if (dup) {
      throw new RestrictedModeError(
        `an invoice to this contact with this date, currency and amount already exists (${dup.invoiceNumber ?? dup.invoiceID})`,
      );
    }
    if (invoices.length < pageSize) return;
  }
}
