import { Account, ReportWithRow } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

export async function listXeroBankAccounts(): Promise<XeroClientResponse<Account[]>> {
  try {
    await xeroClient.authenticate();
    const res = await xeroClient.accountingApi.getAccounts(
      xeroClient.tenantId,
      undefined,
      'Type=="BANK"',
      "Name ASC",
      getClientHeaders(),
    );
    return { result: res.body.accounts ?? [], isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}

export async function getXeroBankSummary(
  fromDate: string,
  toDate: string,
): Promise<XeroClientResponse<ReportWithRow>> {
  try {
    await xeroClient.authenticate();
    const res = await xeroClient.accountingApi.getReportBankSummary(
      xeroClient.tenantId,
      fromDate,
      toDate,
      getClientHeaders(),
    );
    const report = res.body.reports?.[0];
    if (!report) throw new Error("Xero returned no Bank Summary report.");
    return { result: report, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}

// Reports/BankStatement is not in xero-node and may not be open to every app,
// so it is called directly and its status is passed back as-is. It shows the
// imported statement lines, which BankSummary (ledger only) does not.
export async function getXeroBankStatement(
  bankAccountId: string,
  fromDate: string,
  toDate: string,
): Promise<XeroClientResponse<unknown>> {
  try {
    await xeroClient.authenticate();
    const token = xeroClient.readTokenSet().access_token;
    const url =
      `https://api.xero.com/api.xro/2.0/Reports/BankStatement?bankAccountID=${encodeURIComponent(bankAccountId)}` +
      `&fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        "xero-tenant-id": xeroClient.tenantId,
        Accept: "application/json",
        ...getClientHeaders().headers,
      },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Reports/BankStatement answered ${res.status}: ${text.slice(0, 500)}`);
    return { result: JSON.parse(text), isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}
