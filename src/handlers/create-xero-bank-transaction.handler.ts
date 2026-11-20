import { xeroClient } from "../clients/xero-client.js";
import { XeroClientResponse } from "../types/tool-response.js";
import { BankTransaction } from "xero-node";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import {
  assertNoDuplicateBankTransaction,
  bankTransactionSubTotal,
  isRestricted,
  requireIdempotencyKey,
} from "../helpers/write-mode.js";
import { LineItemTrackingInput } from "../helpers/line-item-tracking.js";

interface BankTransactionLineItem {
  description: string;
  quantity: number;
  unitAmount: number;
  accountCode: string;
  taxType: string;
  tracking?: LineItemTrackingInput;
}

type BankTransactionType = "RECEIVE" | "SPEND";

async function createBankTransaction(
  type: BankTransactionType,
  bankAccountId: string,
  contactId: string,
  lineItems: BankTransactionLineItem[],
  reference?: string,
  date?: string,
  idempotencyKey?: string
): Promise<BankTransaction | undefined> {
  const key = requireIdempotencyKey(idempotencyKey);
  await xeroClient.authenticate();
  if (isRestricted()) {
    await assertNoDuplicateBankTransaction({
      type,
      bankAccountId,
      contactId,
      date: date ?? "",
      subTotal: bankTransactionSubTotal(lineItems),
      reference,
    });
  }

  const bankTransaction: BankTransaction = {
    type: BankTransaction.TypeEnum[type],
    bankAccount: {
      accountID: bankAccountId
    },
    contact: {
      contactID: contactId
    },
    lineItems: lineItems,
    date: date ?? new Date().toISOString().split("T")[0],
    reference: reference,
    status: BankTransaction.StatusEnum.AUTHORISED,
    // Reconciling is matching against a statement line, which stays human work.
    isReconciled: isRestricted() ? false : undefined
  };

  const response = await xeroClient.accountingApi.createBankTransactions(
    xeroClient.tenantId, // xeroTenantId
    {
      bankTransactions: [bankTransaction]
    }, // bankTransactions
    true, // summarizeErrors
    undefined, // unitdp
    key, // idempotencyKey
    getClientHeaders()
  );

  const createdBankTransaction = response.body.bankTransactions?.[0];

  return createdBankTransaction;
}

export async function createXeroBankTransaction(
  type: BankTransactionType,
  bankAccountId: string,
  contactId: string,
  lineItems: BankTransactionLineItem[],
  reference?: string,
  date?: string,
  idempotencyKey?: string
): Promise<XeroClientResponse<BankTransaction>> {
  try {
    const createdTransaction = await createBankTransaction(type, bankAccountId, contactId, lineItems, reference, date, idempotencyKey);
  
    if (!createdTransaction) {
      throw new Error("Bank transaction creation failed.");
    }

    return {
      result: createdTransaction,
      isError: false,
      error: null
    };
  } catch (error) {
    return {
      result: null,
      isError: true,
      error: formatError(error)  
    };
  }
}