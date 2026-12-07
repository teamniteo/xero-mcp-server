import { xeroClient } from "../clients/xero-client.js";
import { BankTransaction } from "xero-node";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";
import { formatError } from "../helpers/format-error.js";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BankTransactionFilter {
  bankAccountId?: string;
  contactId?: string;
  where?: string;
  pageSize?: number;
}

export function bankTransactionsWhere(f: BankTransactionFilter): string | undefined {
  for (const [name, id] of [["bankAccountId", f.bankAccountId], ["contactId", f.contactId]]) {
    if (id && !GUID.test(id)) throw new Error(`${name} "${id}" is not a Xero ID (GUID)`);
  }
  const clauses = [
    f.bankAccountId && `BankAccount.AccountID==guid("${f.bankAccountId}")`,
    f.contactId && `Contact.ContactID==guid("${f.contactId}")`,
    f.where?.trim() && `(${f.where.trim()})`,
  ].filter(Boolean);
  return clauses.length ? clauses.join(" AND ") : undefined;
}

async function getBankTransactions(
  page: number,
  filter: BankTransactionFilter,
): Promise<BankTransaction[]> {
  await xeroClient.authenticate();

  const response = await xeroClient.accountingApi.getBankTransactions(xeroClient.tenantId,
      undefined, // ifModifiedSince
      bankTransactionsWhere(filter), // where
      "Date DESC", // order
      page, // page
      undefined, // unitdp
      filter.pageSize ?? 10, // pagesize
      undefined, // references
      getClientHeaders()
  );

  return response.body.bankTransactions ?? [];
}

export async function listXeroBankTransactions(
  page: number = 1,
  filter: BankTransactionFilter = {},
): Promise<XeroClientResponse<BankTransaction[]>> {
  try {
    const bankTransactions = await getBankTransactions(page, filter);

    return {
      result: bankTransactions,
      isError: false,
      error: null
    }
  } catch (error) {
    return {
      result: null,
      isError: true,
      error: formatError(error)
    }
  }
}