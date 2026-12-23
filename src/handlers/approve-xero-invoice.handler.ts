import { Invoice } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

const APPROVABLE: Array<Invoice.StatusEnum | undefined> = [
  Invoice.StatusEnum.DRAFT,
  Invoice.StatusEnum.SUBMITTED,
];

/**
 * Approve a draft or submitted invoice in Xero, leaving its contents as they are
 */
export async function approveXeroInvoice(invoiceId: string): Promise<XeroClientResponse<Invoice>> {
  try {
    await xeroClient.authenticate();

    const existing = await xeroClient.accountingApi.getInvoice(
      xeroClient.tenantId,
      invoiceId,
      undefined, // unitdp
      getClientHeaders(),
    );
    const status = existing.body.invoices?.[0]?.status;
    if (!APPROVABLE.includes(status)) {
      return {
        result: null,
        isError: true,
        error: `Cannot approve invoice because it is ${status ?? "missing"}, not a draft or awaiting approval.`,
      };
    }

    const response = await xeroClient.accountingApi.updateInvoice(
      xeroClient.tenantId,
      invoiceId,
      { invoices: [{ status: Invoice.StatusEnum.AUTHORISED }] },
      undefined, // unitdp
      undefined, // idempotencyKey
      undefined, // allowBackorders
      getClientHeaders(),
    );
    const approved = response.body.invoices?.[0];
    if (approved?.status !== Invoice.StatusEnum.AUTHORISED) {
      throw new Error(`Invoice approval failed. Current status: ${approved?.status ?? "unknown"}`);
    }

    return { result: approved, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}
