import { BankTransaction, ManualJournal } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { getClientHeaders } from "./get-client-headers.js";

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
// With XERO_AUTH=keychain the mode defaults to restricted; "full" restores
// upstream behaviour. Any other value refuses to start.
export type WriteMode = "full" | "restricted";

export function writeMode(): WriteMode {
  const v = process.env.XERO_WRITE_MODE;
  if (v === undefined || v === "") {
    return process.env.XERO_AUTH === "keychain" ? "restricted" : "full";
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
      "create-bank-transaction needs an idempotencyKey (at least 8 characters) derived from the source document and line",
    );
  }
  return key.trim();
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface BankTransactionFingerprint {
  bankAccountId: string;
  date: string; // YYYY-MM-DD
  subTotal: number;
  reference?: string;
}

// Xero's where-clause GUID and date syntax.
export function duplicateWhereClause(f: BankTransactionFingerprint): string {
  const [y, m, d] = f.date.split("-").map(Number);
  return `BankAccount.AccountID==guid("${f.bankAccountId}") && Date==DateTime(${y},${m},${d}) && Status=="AUTHORISED"`;
}

export function isDuplicate(existing: BankTransaction, f: BankTransactionFingerprint): boolean {
  return (
    round2(Number(existing.subTotal ?? Number.NaN)) === round2(f.subTotal) &&
    (existing.reference ?? "") === (f.reference ?? "")
  );
}

// Refuse a second transaction with the same bank account, date, amount and
// reference. The idempotency key only protects a retry within Xero's key
// window; this catches the same payload sent again days later.
export async function assertNoDuplicateBankTransaction(f: BankTransactionFingerprint): Promise<void> {
  if (!isRestricted()) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
    throw new RestrictedModeError("create-bank-transaction needs an explicit date (YYYY-MM-DD)");
  }
  const res = await xeroClient.accountingApi.getBankTransactions(
    xeroClient.tenantId,
    undefined,
    duplicateWhereClause(f),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined, // references
    getClientHeaders(),
  );
  const dup = (res.body.bankTransactions ?? []).find((t) => isDuplicate(t, f));
  if (dup) {
    throw new RestrictedModeError(
      `a bank transaction with this account, date, amount and reference already exists (${dup.bankTransactionID})`,
    );
  }
}
