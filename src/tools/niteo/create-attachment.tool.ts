import { z } from "zod";
import { createXeroAttachment } from "../../handlers/create-xero-attachment.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const CreateAttachmentTool = CreateXeroTool(
  "create-attachment",
  `Attach a local file (PDF, CSV, image) to a bank transaction, invoice or manual journal in Xero.
  The file must be under the directory named by XERO_ATTACHMENT_ROOT.`,
  {
    target: z.enum(["bank-transaction", "invoice", "manual-journal"]),
    id: z.string().describe("BankTransactionID, InvoiceID or ManualJournalID"),
    filePath: z.string().describe("Absolute path to the file"),
    fileName: z.string().optional().describe("Name shown in Xero; defaults to the file's name"),
  },
  async ({ target, id, filePath, fileName }) => {
    const res = await createXeroAttachment(target, id, filePath, fileName);
    if (res.isError) {
      return { content: [{ type: "text" as const, text: `Error attaching file: ${res.error}` }] };
    }
    return {
      content: [
        {
          type: "text" as const,
          text: `Attached ${res.result.fileName} (${res.result.contentLength} bytes) to ${target} ${id}. AttachmentID: ${res.result.attachmentID}`,
        },
      ],
    };
  },
);

export default CreateAttachmentTool;
