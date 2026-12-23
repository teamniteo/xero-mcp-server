# Niteo fork

[teamniteo/xero-mcp-server](https://github.com/teamniteo/xero-mcp-server) (private): [XeroAPI/xero-mcp-server](https://github.com/XeroAPI/xero-mcp-server) plus Niteo's changes, on `main`. The `upstream` remote points at Xero's repo. Changes are kept in separate files where possible so upstream merges stay small.

## What it adds

- **`XERO_AUTH=pkce`** (`src/auth/`): PKCE login (`node dist/index.js login`) with the refresh token in a JSON file only its owner can read, at the path `XERO_TOKEN_FILE` names. Nothing goes in the macOS Keychain. Every server process that uses the same client ID shares that token. Refreshes run under a lock directory in `~/Library/Caches/xero-mcp-server/`, because Xero rotates the refresh token on each use. A token request is aborted after 20 s, a lock older than 30 s is taken over, and a waiter gives up after 45 s; the holder writes tokens and removes the lock only while the lock is still its own. Each process keeps the access token in memory and reads the token file only when it nears expiry.
- **Org pinned by name**: `XERO_TENANT_NAME` must equal a connected org's name exactly, or the server refuses to start. Upstream uses `tenants[0]`.
- **`XERO_WRITE_MODE=restricted`** (`src/helpers/write-mode.ts`), the default with PKCE auth:
  - Write tools are allowlisted: create/update-bank-transaction, create/update-invoice, create/update-manual-journal, create-contact, create-attachment.
  - Bank transactions need an `idempotencyKey` and an explicit date, are created with `isReconciled: false`, are refused if one with the same type, account, contact, date, amount and reference exists, and can't be edited once reconciled. Account and contact IDs must be GUIDs.
  - Invoices and manual journals are drafts only, both on create and on update. Write mode checks this itself, in addition to the upstream invoice handlers.
  - New invoices need an `idempotencyKey`, an explicit date and a `currencyCode`, and are refused if one to the same contact with the same date, currency, amount and pretax amounts on each taxable line exists, unless it is deleted or voided. Distinct supplier invoice numbers distinguish bills. Sales invoice references are ignored, so a hand-made invoice without one still counts.
- **New tools** (`src/tools/niteo/`): `create-attachment` (files under `XERO_ATTACHMENT_ROOT` only), `list-bank-accounts`, `get-bank-summary`, `get-bank-statement` (experimental, calls `Reports/BankStatement` directly). `approve-invoice` approves a draft or submitted invoice or bill and changes nothing else on it. It is a write tool outside the restricted allowlist, so it exists only with `XERO_WRITE_MODE=full`.

## Setup

1. Create a Xero app of type **PKCE** at developer.xero.com, with redirect URI `http://localhost:8977/callback`.
2. `npm ci && npm run build`
3. `XERO_CLIENT_ID=<id> XERO_TOKEN_FILE=<path> node dist/index.js login`, and approve every org you need on Xero's consent screen.
4. In the MCP client config, set `XERO_AUTH=pkce`, `XERO_CLIENT_ID`, `XERO_TENANT_NAME`, `XERO_TOKEN_FILE`, and optionally `XERO_ATTACHMENT_ROOT`.

If Xero rejects a scope at login (`invalid_scope`), override the list with `XERO_SCOPES` (space-separated). The defaults are in `src/auth/login.ts`.

## Updating from upstream

```sh
git fetch upstream && git merge upstream/main
npm ci && npm test && npm run build
```

After merging, check that any new write tools upstream added are still absent in restricted mode (`src/__tests__/registered-tools.test.ts`).
