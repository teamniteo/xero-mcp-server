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
import { resolveLineItemTracking, trackingSignature } from "../helpers/line-item-tracking.js";
import { BankTransactionLineItem as LineItemInput, BankTransactionType } from "../helpers/bank-transaction-line-item.js";

type BankTransactionLineItem = Omit<LineItemInput, "lineItemID">;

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
  const resolvedLineItems = await resolveLineItemTracking(lineItems);
  if (isRestricted()) {
    await assertNoDuplicateBankTransaction({
      type,
      bankAccountId,
      contactId,
      date: date ?? "",
      subTotal: bankTransactionSubTotal(lineItems),
      reference,
      tracking: trackingSignature(resolvedLineItems),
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
    lineItems: resolvedLineItems,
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