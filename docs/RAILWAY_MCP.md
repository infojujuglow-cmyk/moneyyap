# Deploy the MoneyYap MCP service on Railway

MoneyYap's Expo web app stays on Vercel. Supabase stays the Auth and database backend. Railway runs only the Node Streamable HTTP MCP service in `mcp/`.

## Security gate before deploying

Do not make the MCP service public until these checks pass against the **cloud** Supabase project. `supabase/config.toml` configures local development; applying the SQL migration does not enable the hosted Auth hook or OAuth server.

1. In Supabase **Authentication → Hooks**, enable **Custom Access Token** with Postgres function `private.moneyyap_mcp_access_token_hook`. Confirm it is enabled in the cloud project. The migration grants `supabase_auth_admin` permission to execute it.
2. In **Authentication → OAuth Server**, enable the server, use `/oauth/consent` as the authorization path, and enable dynamic client registration for ChatGPT. Confirm the Vercel web origin is the Auth Site URL or an allowed redirect and that `/oauth/consent` resolves on Vercel.
3. Request a fresh test OAuth token through a synthetic user and decode it **locally**. Confirm `role=moneyyap_mcp`, a nonempty `client_id`, the expected issuer, and a future expiry. Never paste the token or a refresh token into logs or chat. Refresh it and confirm the replacement token still has `role=moneyyap_mcp` and the same `client_id`. A normal web/mobile session should remain `role=authenticated`.
4. With the OAuth token, verify PostgREST denies `profiles`, ordinary write RPCs, private accounts, and workspaces outside the approved connection. Verify it permits only the selected Spaces/accounts through MCP. Pause/revoke the connection and verify the next MCP call fails.
5. Check the public authorization server discovery document at `https://<project-ref>.supabase.co/.well-known/oauth-authorization-server/auth/v1`. It must publish the authorization, token, and registration endpoints and PKCE `S256`. Supabase OAuth supports only standard scopes (`openid`, `email`, `profile`, `phone`), so MoneyYap's `context:read` and `transactions:write` permissions are enforced in `agent_connections` and RLS, not as OAuth scopes. Confirm refresh-token behavior with the actual ChatGPT connection; Supabase documents a refresh-token grant, while ChatGPT warns that providers without advertised offline access may require reauthorization.

If any of these checks fail, leave the service undeployed. The MCP server rejects tokens without the restricted role, but an incorrectly enabled hook could expose ordinary Supabase OAuth tokens to other project APIs.

## Railway service settings

1. In Railway, create a **new service** from the MoneyYap GitHub repository. Keep it separate from the Vercel project. Select the intended branch and set **Root Directory** to `/mcp`.
2. Set **Build Command** to `npm run build` and **Start Command** to `npm start`. The package requires Node 22 or newer and its lockfile supports `npm ci`; the build command checks server syntax. No Expo export or database migration runs on Railway.
3. Generate a Railway public domain (or attach a custom domain) and copy its exact HTTPS origin, with no trailing `/mcp` path. Set **Healthcheck Path** to `/health`. Railway injects `PORT`; do not hard-code it. The server listens on `0.0.0.0:$PORT` and accepts Railway's `healthcheck.railway.app` probe host.
4. Set only these service variables:

   | Variable | Required value |
   | --- | --- |
   | `SUPABASE_URL` | Exact Supabase project origin, `https://<project-ref>.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | This project's publishable/anon key, **never** a service-role or secret key |
   | `MCP_PUBLIC_URL` | Exact Railway/custom **HTTPS origin**, such as `https://<railway-domain>` |

   `PORT` is supplied by Railway. Do not set `SUPABASE_SERVICE_ROLE_KEY`, a database password, OAuth client secret, or bank credentials on this service.

5. Deploy. Check that Railway reports healthy and that `GET https://<railway-domain>/health` returns `{"status":"ok"}`. The final MCP endpoint is `https://<railway-domain>/mcp`. Keep the domain stable after authorizing clients; changing it changes the OAuth protected resource identifier.

## Acceptance checks after deployment

- `GET /.well-known/oauth-protected-resource/mcp` must return the public `/mcp` resource and Supabase authorization server. An unauthenticated `POST /mcp` must return `401` with a `WWW-Authenticate` header pointing to resource metadata. A random, expired, ordinary `authenticated` role, revoked-client, or cross-workspace token must fail.
- Use [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector) against the HTTPS `/mcp` URL. Complete OAuth with a **synthetic** MoneyYap user and one test workspace, Space, and account. `tools/list` must show exactly 11 tools. Call each: `get_workspaces`, `get_accounts`, `get_categories`, `get_transaction_context`, `search_transactions`, `check_duplicate`, `get_import_status`, `submit_transaction`, `submit_transactions_batch`, `submit_transfer`, and `submit_transaction_for_review`.
- For writes, keep the connection in **Review all** mode. Confirm each accepted proposal appears in Transaction Inbox and does **not** change a balance until a person approves it. Test duplicate references, invalid accounts, pending/failed settlement, and a transfer/card payment with no category. Confirm expense/income totals do not count transfers. Check another workspace and a private account remain invisible.
- Create a **draft** ChatGPT custom MCP app with the same HTTPS `/mcp` URL. Complete its OAuth flow, inspect all tool descriptions, test token refresh after expiry, and verify write actions require the intended review. Publish only after the Inspector and isolation checks pass.

The server has a 256 KiB request limit and a process-local 120 requests/minute guard. For multiple Railway replicas or stronger abuse protection, add an ingress-wide rate limit. Keep one replica until that is configured.
