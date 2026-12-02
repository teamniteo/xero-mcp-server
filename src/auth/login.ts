import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { FileStore } from "./token-file.js";
import { TokenManager } from "./token-manager.js";

export const AUTHORIZE_URL = "https://login.xero.com/identity/connect/authorize";
export const DEFAULT_REDIRECT_URI = "http://localhost:8977/callback";

// What the restricted write mode needs, and nothing it forbids: no
// accounting.payments (write), no payroll. Granular names, as required for
// apps registered after Xero split the broad scopes in March 2026.
export const DEFAULT_SCOPES = [
  "offline_access",
  "accounting.banktransactions",
  "accounting.invoices",
  "accounting.manualjournals",
  "accounting.attachments",
  "accounting.contacts",
  "accounting.payments.read",
  "accounting.settings.read",
  "accounting.reports.banksummary.read",
  "accounting.reports.balancesheet.read",
  "accounting.reports.profitandloss.read",
  "accounting.reports.trialbalance.read",
  "accounting.reports.aged.read",
];

const CALLBACK_TIMEOUT_MS = 300_000;

const base64url = (b: Buffer) => b.toString("base64url");

// Build the authorise URL by hand: URLSearchParams encodes the spaces between
// scopes as "+", and Xero rejects the whole request with invalid_scope when
// they are not "%20".
export function authorizeUrl(p: {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  challenge: string;
}): string {
  const q: Record<string, string> = {
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    scope: p.scopes.join(" "),
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  };
  return `${AUTHORIZE_URL}?${Object.entries(q)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&")}`;
}

function page(heading: string, detail: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>${esc(heading)}</title>
<body style="font-family: system-ui; margin: 4rem auto; max-width: 32rem">
<h1>${esc(heading)}</h1><p>${esc(detail)}</p>`;
}

// The loopback addresses to listen on for a redirect URI's host. "localhost"
// can resolve to ::1 or 127.0.0.1 depending on the browser, so it gets both.
export function loopbackHosts(hostname: string): string[] {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost") return ["127.0.0.1", "::1"];
  if (host === "127.0.0.1" || host === "::1") return [host];
  throw new Error(`XERO_REDIRECT_URI must point at localhost, 127.0.0.1 or [::1], not ${hostname}`);
}

// Serve exactly one request on the loopback redirect URI and return its query.
// Bound to loopback addresses only, so the code cannot arrive from anywhere
// but this machine.
function catchRedirect(redirectUri: string): Promise<URLSearchParams> {
  const url = new URL(redirectUri);
  const hosts = loopbackHosts(url.hostname);
  return new Promise((resolve, reject) => {
    const servers: Server[] = [];
    const closeAll = () => servers.forEach((s) => s.close());
    const timer = setTimeout(() => {
      closeAll();
      reject(new Error("No answer from Xero within 5 minutes. Run login again."));
    }, CALLBACK_TIMEOUT_MS);
    const handler = (req: IncomingMessage, res: ServerResponse) => {
      const got = new URL(req.url ?? "/", redirectUri);
      if (got.pathname !== url.pathname) {
        res.writeHead(404).end();
        return;
      }
      const q = got.searchParams;
      // The landing page must say what Xero actually said: a refusal comes
      // back as error=, not code=.
      const [heading, detail] = q.has("error")
        ? ["Xero refused the connection", q.get("error_description") ?? q.get("error") ?? ""]
        : q.has("code")
          ? ["Connected to Xero", "You can close this tab and go back to the terminal."]
          : ["Unexpected redirect", "Xero sent neither a code nor an error. Check the terminal."];
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page(heading, detail));
      clearTimeout(timer);
      closeAll();
      resolve(q);
    };
    // A host this machine has no address for (IPv6 turned off) is skipped;
    // login fails only if no loopback address can be listened on.
    let failed = 0;
    for (const host of hosts) {
      const server = createServer(handler);
      servers.push(server);
      server.on("error", (error: NodeJS.ErrnoException) => {
        const unavailable = error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT";
        if (unavailable && ++failed < hosts.length) return;
        clearTimeout(timer);
        closeAll();
        reject(error);
      });
      server.listen(Number(url.port), host);
    }
  });
}

// Authorise this machine against Xero with PKCE (no client secret) and store
// the refresh token in the file XERO_TOKEN_FILE. Approve every org the server instances
// will need in the one Xero consent screen: all of them share this login.
export async function login(): Promise<void> {
  const clientId = process.env.XERO_CLIENT_ID;
  if (!clientId) throw new Error("Set XERO_CLIENT_ID to the PKCE app's client ID.");
  const tokenFile = process.env.XERO_TOKEN_FILE;
  if (!tokenFile) throw new Error("Set XERO_TOKEN_FILE to where the refresh token is kept.");
  const redirectUri = process.env.XERO_REDIRECT_URI ?? DEFAULT_REDIRECT_URI;
  const scopes = process.env.XERO_SCOPES?.split(/\s+/).filter(Boolean) ?? DEFAULT_SCOPES;

  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));
  const url = authorizeUrl({ clientId, redirectUri, scopes, state, challenge });

  const waiting = catchRedirect(redirectUri);
  console.error(`Opening Xero in your browser. If it does not open, visit:\n${url}\n`);
  execFile("open", [url], () => undefined);

  const q = await waiting;
  if (q.has("error")) throw new Error(`Xero refused: ${q.get("error_description") ?? q.get("error")}`);
  if (q.get("state") !== state) throw new Error("State mismatch on the redirect; not trusting it.");
  const code = q.get("code");
  if (!code) throw new Error("Xero redirected back without a code.");

  const manager = new TokenManager(clientId, new FileStore(tokenFile));
  const accessToken = await manager.exchangeCode(code, verifier, redirectUri);
  const orgs = (await manager.connections(accessToken)).filter(
    (c) => c.tenantType === "ORGANISATION",
  );
  console.error(`Logged in. Refresh token stored in ${tokenFile}.`);
  console.error("Orgs this login can reach (use the exact name as XERO_TENANT_NAME):");
  for (const o of orgs) console.error(`  ${o.tenantName}`);
}
