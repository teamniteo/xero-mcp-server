import { Invoice } from "xero-node";
import { z } from "zod";
import { approveXeroInvoice } from "../../handlers/approve-xero-invoice.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";
import { DeepLinkType, getDeepLink } from "../../helpers/get-deeplink.js";

const ApproveInvoiceTool = CreateXeroTool(
  "approve-invoice",
  `Approve a draft or submitted invoice or bill in Xero by its ID, which posts it to the ledger. Nothing else on it changes.
  Only call this when the user has asked to approve this invoice. Show the invoice link to the user when available.`,
  {
    invoiceId: z.string().describe("The ID of the invoice to approve."),
  },
  async ({ invoiceId }: { invoiceId: string }) => {
    const res = await approveXeroInvoice(invoiceId);
    if (res.isError) {
      return { isError: true, content: [{ type: "text" as const, text: `Error approving invoice: ${res.error}` }] };
    }

    const invoice = res.result;
    const deepLink = invoice.invoiceID
      ? await getDeepLink(
          invoice.type === Invoice.TypeEnum.ACCREC ? DeepLinkType.INVOICE : DeepLinkType.BILL,
          invoice.invoiceID,
        ).catch(() => null)
      : null;

    return {
      content: [
        {
          type: "text" as const,
          text: [
            "Invoice approved:",
            `ID: ${invoice.invoiceID}`,
            `Number: ${invoice.invoiceNumber}`,
            `Contact: ${invoice.contact?.name}`,
            `Type: ${invoice.type}`,
            `Total: ${invoice.total} ${invoice.currencyCode}`,
            `Status: ${invoice.status}`,
            deepLink ? `Link to view: ${deepLink}` : null,
          ].filter(Boolean).join("\n"),
        },
      ],
    };
  },
);

export default ApproveInvoiceTool;
