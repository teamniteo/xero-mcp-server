import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, sep } from "node:path";
import { Attachment } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

export type AttachmentTarget = "bank-transaction" | "invoice" | "manual-journal";

// Xero's limit per attachment.
const MAX_BYTES = 25 * 1024 * 1024;

// Only files under XERO_ATTACHMENT_ROOT can be uploaded, so a confused or
// manipulated tool call cannot send an arbitrary local file to Xero.
export function resolveAttachmentPath(filePath: string, root = process.env.XERO_ATTACHMENT_ROOT): string {
  if (!root) throw new Error("XERO_ATTACHMENT_ROOT is not set; attachments are disabled.");
  const realRoot = realpathSync(root);
  const real = realpathSync(filePath);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) {
    throw new Error(`${filePath} is outside XERO_ATTACHMENT_ROOT (${realRoot}).`);
  }
  const size = statSync(real).size;
  if (size === 0) throw new Error(`${filePath} is empty.`);
  if (size > MAX_BYTES) throw new Error(`${filePath} is larger than Xero's 25 MB attachment limit.`);
  return real;
}

export async function createXeroAttachment(
  target: AttachmentTarget,
  id: string,
  filePath: string,
  fileName?: string,
): Promise<XeroClientResponse<Attachment>> {
  try {
    const path = resolveAttachmentPath(filePath);
    const body = readFileSync(path);
    const name = fileName ?? basename(path);
    // Same file on the same record is the same request: retries do not duplicate it.
    const key = `attach-${id}-${createHash("sha256").update(body).digest("hex").slice(0, 32)}`;
    await xeroClient.authenticate();
    const api = xeroClient.accountingApi;
    const t = xeroClient.tenantId;
    const response =
      target === "bank-transaction"
        ? await api.createBankTransactionAttachmentByFileName(t, id, name, body, key, getClientHeaders())
        : target === "invoice"
          ? await api.createInvoiceAttachmentByFileName(t, id, name, body, false, key, getClientHeaders())
          : await api.createManualJournalAttachmentByFileName(t, id, name, body, key, getClientHeaders());
    const attachment = response.body.attachments?.[0];
    if (!attachment) throw new Error("Xero returned no attachment.");
    return { result: attachment, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}
