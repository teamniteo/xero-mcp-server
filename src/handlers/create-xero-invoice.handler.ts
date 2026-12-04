import { xeroClient } from "../clients/xero-client.js";
import { XeroClientResponse } from "../types/tool-response.js";
import { formatError } from "../helpers/format-error.js";
import { Invoice, LineItemTracking } from "xero-node";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import {
  assertInvoiceIsDraft,
  assertNoDuplicateInvoice,
  isRestricted,
  requireIdempotencyKey,
} from "../helpers/write-mode.js";
import { resolveLineItemTracking } from "../helpers/line-item-tracking.js";

interface InvoiceLineItem {
  description: string;
  quantity: number;
  unitAmount: number;
  accountCode: string;
  taxType: string;
  itemCode?: string;
  tracking?: LineItemTracking[];
}

async function createInvoice(
  contactId: string,
  lineItems: InvoiceLineItem[],
  type: Invoice.TypeEnum,
  reference: string | undefined,
  date: string | undefined,
  dueDate: string | undefined,
  currencyCode: string | undefined,
  idempotencyKey: string | undefined,
): Promise<Invoice | undefined> {
  const key = requireIdempotencyKey(idempotencyKey);
  await xeroClient.authenticate();
  if (isRestricted()) {
    await assertNoDuplicateInvoice({
      type,
      contactId,
      supplierInvoiceNumber: type === Invoice.TypeEnum.ACCPAY ? reference : undefined,
      date: date ?? "",
      currencyCode: currencyCode ?? "",
      lineItems,
    });
  }

  const invoice: Invoice = {
    type: type,
    contact: {
      contactID: contactId,
    },
    lineItems: lineItems ? await resolveLineItemTracking(lineItems) : undefined,
    date: date || new Date().toISOString().split("T")[0], // Use provided date or today's date
    dueDate:
      dueDate ||
      new Date(
        (date ? Date.parse(date) : Date.now()) + 30 * 24 * 60 * 60 * 1000,
      )
        .toISOString()
        .split("T")[0],
    ...(currencyCode
      ? { currencyCode: currencyCode as unknown as Invoice["currencyCode"] }
      : {}),
    ...(type === Invoice.TypeEnum.ACCPAY
      ? { invoiceNumber: reference }
      : { reference: reference }),
    status: Invoice.StatusEnum.DRAFT,
  };
  assertInvoiceIsDraft(invoice.status, "the new invoice");

  const response = await xeroClient.accountingApi.createInvoices(
    xeroClient.tenantId,
    {
      invoices: [invoice],
    }, // invoices
    true, //summarizeErrors
    undefined, //unitdp
    key, //idempotencyKey
    undefined, //allowBackorders
    getClientHeaders(),
  );
  const createdInvoice = response.body.invoices?.[0];
  return createdInvoice;
}

/**
 * Create a new invoice in Xero
 */
export async function createXeroInvoice(
  contactId: string,
  lineItems: InvoiceLineItem[],
  type: Invoice.TypeEnum = Invoice.TypeEnum.ACCREC,
  reference?: string,
  date?: string,
  dueDate?: string,
  currencyCode?: string,
  idempotencyKey?: string,
): Promise<XeroClientResponse<Invoice>> {
  try {
    const createdInvoice = await createInvoice(
      contactId,
      lineItems,
      type,
      reference,
      date,
      dueDate,
      currencyCode,
      idempotencyKey,
    );

    if (!createdInvoice) {
      throw new Error("Invoice creation failed.");
    }

    return {
      result: createdInvoice,
      isError: false,
      error: null,
    };
  } catch (error) {
    return {
      result: null,
      isError: true,
      error: formatError(error),
    };
  }
}
