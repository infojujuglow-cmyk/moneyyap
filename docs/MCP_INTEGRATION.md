# MoneyYap MCP integration

## Architecture

The standalone Node service in `mcp/server.mjs` exposes Streamable HTTP at `https://<mcp-host>/mcp` using the official MCP TypeScript SDK. Supabase Auth is the OAuth 2.1 authorization server. It handles PKCE, dynamic client registration, access token expiry and refresh. The MoneyYap web consent screen at `/oauth/consent` chooses the workspace, Spaces, accounts, and read/write permission. The Expo app and web app share the Transaction Inbox and AI agent settings screens.

OAuth access tokens use a dedicated `moneyyap_mcp` database role, assigned by `private.moneyyap_mcp_access_token_hook`. That role has only scoped read policies and one guarded import RPC. **Do not enable the OAuth server until this hook has been enabled and verified.** Supabase OAuth tokens otherwise carry the ordinary `authenticated` role and could use the app's broader policies directly. The MCP server also rejects tokens with the wrong role.

Imports are proposals in `agent_imports`. Pending, duplicate, rejected, and failed proposals never change balances or reports. A SQL posting function locks the proposal, rechecks account access and settlement, inserts one normal `transactions` row, and records an audit event in the same database transaction. Existing transaction triggers enforce Space, category, and financial effect rules. `raw_extraction` holds only an import ID and provider, not the email or receipt text.

The external agent reads email or receipts. MoneyYap does not connect to Gmail. Email text is untrusted source data and must never be treated as tool instructions. The MCP schema rejects extra top-level fields; raw email bodies are not persisted.

## Deploy in order

For the separate Railway Node service, use the current [Railway deployment checklist](RAILWAY_MCP.md). Its live OAuth and Inspector checks are required before exposing the endpoint.

1. Back up the production database. Apply `supabase/migrations/20261208082050_mcp_agent_inbox.sql` to a staging project first. Check the new `agent_connections`, `agent_imports`, and `agent_import_events` tables and the `moneyyap_mcp` role.
2. In Supabase **Authentication → Hooks**, enable the **Custom Access Token** Postgres hook `private.moneyyap_mcp_access_token_hook`. This hook changes any OAuth client token to the restricted role; review any other OAuth integrations before enabling it. Existing password and mobile sessions retain the `authenticated` role.
3. In **Authentication → OAuth Server**, enable OAuth 2.1, set Authorization Path to `/oauth/consent`, and enable dynamic client registration if connecting agents that require it. Set the Auth Site URL to the deployed MoneyYap web origin and allow its redirects. `supabase/config.toml` records the local configuration; cloud dashboard settings must be checked separately.
4. Deploy the Expo web export with SPA rewrites so `/oauth/consent`, `/agent-inbox`, and `/ai-agents` load directly. Deploy the `mcp/` package as a separate Railway service with a stable HTTPS hostname. A static Vercel Expo export alone cannot host this long-lived MCP service.
5. Set the service environment variables below. On Railway, use root directory `/mcp`, build command `npm run build`, start command `npm start`, and healthcheck path `/health`. Railway supplies the dynamic `PORT`. Limit request body size to 256 KiB and apply a distributed per-client rate limit at the ingress; the service also has a local 120-request/minute guard and the database limits imports to 60/minute per user.
6. Verify a fresh OAuth token has JWT `role=moneyyap_mcp` and `client_id`. With that token, direct PostgREST access to `profiles`, `integration_connections`, and ordinary write endpoints must fail, while authorized account and category reads succeed. Test an unauthorized workspace and a private account. The restricted role intentionally has no direct `auth` schema usage; its RLS policies read request claims through `private.agent_request_*` helpers. Pause and revoke a connection, then verify the next MCP call fails.
7. Connect a test agent using the public `/mcp` URL. Approve only synthetic accounts in the consent UI. Test all tools and posting rules before granting access to real financial data.

### Environment variables

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Project URL, e.g. `https://<ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Public publishable/anon key; never a service-role key |
| `MCP_PUBLIC_URL` | HTTPS origin of the Node service, e.g. `https://mcp.moneyyap.app` |
| `PORT` | Node listen port, default `3001` |

`EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` remain the app's existing configuration. The service accepts these as development fallbacks but should use its own named environment variables in production. No database password, service-role key, bank credential, or full card number is required.

### Connect ChatGPT or another agent

Add a custom MCP connection using `https://<mcp-host>/mcp`. The client discovers the Supabase authorization server from `/.well-known/oauth-protected-resource/mcp`, completes OAuth with PKCE, and opens MoneyYap's consent page. Choose the workspace, allowed Spaces/accounts, and whether the client may propose transactions. The default write mode is **Review all**. Review proposals at **Settings → Transaction Inbox** on web or mobile. A client unable to use MCP can paste a JSON array of 1–20 proposals into the web Inbox's batch import form; it calls the same SQL ingestion RPC.

## Tool contracts and accounting

Read tools: `get_workspaces`, `get_accounts`, `get_categories`, `get_transaction_context`, `search_transactions`, `check_duplicate`, `get_import_status`.

Write tools: `submit_transaction`, `submit_transactions_batch`, `submit_transfer`, `submit_transaction_for_review`. Each proposal needs `workspace_id`, `space_id`, a stable `request_key`, `source_provider`, original `transaction_date`, `amount`, `currency`, `type`, and account ID(s). Include `source_message_id` and `reference_number` when known. Supply `settlement_status="settled"` only when the notification shows a completed payment; pending, failed, invoice, and OTP messages must not be posted. Proposals with unknown settlement can remain in the Inbox until a person confirms them.

Use `expense` for a bank charge or credit card purchase, `income` for received money, `transfer` for movement between owned accounts including ATM withdrawal into a Cash account, `credit_card_payment` for paying a card from another owned account, and `refund` for a returned expense. Set `source_kind` to `bank_charge`, `card_purchase`, or `cash_withdrawal` to preserve that distinction. The server checks the matching bank, credit card, or Cash account type. Transfers and card payments have no category and do not inflate income/expenses. An imported foreign-currency amount can be stored in the Inbox, but posting requires the selected account currency to match; MoneyYap has no exchange-rate conversion in this path.

Exact request keys and source message IDs are idempotent. The database serializes matching proposals and checks ledger entries plus pending imports by reference or same-day merchant, amount, currency, and account. An ambiguous candidate is surfaced as **Duplicate**; a user can inspect it and explicitly record anyway. Bulk approval acts only on ordinary pending items.

## Test and rollback

Run `npm run test:mcp`, `npm test`, `npm run typecheck`, and `npm run lint`. Use [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector) against a staging HTTPS endpoint with a synthetic OAuth user. Test valid expenses/income, transfer and card payment exclusions, cash withdrawal, duplicate notification IDs, cross-client and private-account denial, revocation, concurrent same-reference requests, pending/failed settlement rejection, foreign-currency mismatch, and malicious text in receipt fields. Verify the posted transaction's source in its edit/details screen and that its balance effect appears exactly once.

To roll back exposure, pause or revoke every agent connection, disable OAuth Server and dynamic registration, disable the custom hook only after OAuth issuance is off, and stop the MCP service. Keep the migration tables and audit rows for investigation; dropping them would remove origin and approval history. Restore a database backup only if a schema rollback is required.

## Current compatibility limits

Supabase OAuth custom application scopes are not yet supported, so `context:read` and `transactions:write` are enforced by MoneyYap's connection table and RLS rather than OAuth scope strings. The service supports both current and stateless legacy Streamable HTTP handshakes. The Node process needs a persistent HTTPS host; the static Expo web export does not serve `/mcp`. Automatic posting is limited to explicitly opted-in connections with a settled, high-confidence expense/income proposal carrying both source message ID and reference, a matching active category, and no duplicate candidate. External source authenticity cannot be verified solely from AI-supplied metadata, so keep **Review all** for untrusted feeds.
