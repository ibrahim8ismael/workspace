# Shareable workspace invitation links

Status — implemented locally. Deployment and final retirement of the recipient-bound flow remain pending.

## Product logic

“Global” means one active, reusable link per company workspace. A workspace owner or admin opens **Workspace → Invitations**, creates the link, and copies the same URL whenever they need to share it. They can paste it into WhatsApp, Slack, SMS, email, or any other channel. The app displays and returns the URL only to authorized workspace owners and admins. Anyone who receives the URL, including through forwarding, can use it to request membership with a verified account.

| Action | Expected result |
| --- | --- |
| Create link | The workspace starts with sharing disabled. Creating a link enables sharing for seven days. |
| Copy link | The admin can copy the same active URL after refreshing or signing back in. Show the expiry and explain that forwarding grants the same ability to join. |
| Open link | Show a generic landing page. Visitors sign in or create and verify an account, then return to the invitation. Visiting or previewing the URL does not create membership. |
| Join workspace | Show the workspace name and a **Join workspace** confirmation. A successful join grants the `member` role and opens the workspace through its normal entry route. |
| Already a member | Open the workspace with the current role and preserve the member count. |
| Previously revoked membership | Reject public-link re-entry for accounts with a revoked membership record. A workspace admin must explicitly restore access if appropriate. This also covers users who left voluntarily because the current model stores both outcomes as `revoked`. |
| Replace link | Atomically issue a new URL and invalidate the previous one. The next seven-day window starts immediately. |
| Disable or expire link | Stop new admissions through the URL. Memberships that have already been granted remain active. |
| Workspace unavailable | Expired, replaced, disabled, unknown, suspended and deleted invitations show the same unavailable-link message. A valid link to a full workspace shows a capacity message to verified recipients. |

The seven-day duration matches the current invitation lifetime. The existing 30-member workspace limit applies at join time. Creating a link reserves no seats. A forwarded URL carries the same joining permission as the original copy, so a link posted to a public channel can admit verified strangers while workspace capacity permits.

## API and storage

| Endpoint | Access and behavior |
| --- | --- |
| `GET /api/workspaces/:workspaceId/invite-link` | Owner or admin. Return link status and expiry, plus the canonical URL only for the active generation. Send `Cache-Control: no-store`. |
| `PUT /api/workspaces/:workspaceId/invite-link` | Owner or admin. Create or replace with the expected current generation and an idempotency key. A stale admin action returns a conflict so the UI can reload the current state. |
| `DELETE /api/workspaces/:workspaceId/invite-link` | Owner or admin. Disable only the expected generation. Repeated requests for the same disabled generation are safe. |
| `POST /api/invite-links/preview` | Verified account. Accept a strictly validated token in the JSON body. Return the company name only when the invitation is valid. Apply request limits and `no-store`. |
| `POST /api/invite-links/accept` | Verified account. Accept the token in the JSON body and use existing CSRF and idempotency conventions. Return the accepted workspace using the existing workspace DTO. |
| `GET /api/workspaces/:workspaceId/removed-members` | Owner or admin. Return restorable member names and IDs. Supply the returned `next` as `after` to page through the list. |
| `POST /api/workspaces/:workspaceId/removed-members/:userId/restore` | Owner or admin. Restore an eligible record as `member` if space is available. Owners can restore removed admins as members. Admins can restore ordinary members. Requires an idempotency key. |

- Store one invite-link record per workspace, keyed by workspace ID, with a unique indexed token digest, a generation ID, encrypted token, issuer, creation and expiry timestamps, and disabled state. A timestamp check controls validity. Remove the encrypted token on disable and during expired-link cleanup. Retain lifecycle events through existing audit storage.
- Generate each secret from 32 cryptographically random bytes and encode it as unpadded base64url. Use the digest for lookup and authenticated encryption for admin retrieval. The API derives a dedicated invite-link encryption key from `OUTBOX_ENCRYPTION_KEY`. Keep the root key stable across deploys. Disable or replace existing links when rotating it. Keep raw tokens out of general workspace responses, audit events, logs, metrics and durable idempotency results. Store only a generation reference for management retries and reauthorize reads before returning a URL.
- Build the URL from the trusted `APP_ORIGIN`, using a dedicated route such as `/invitations/join#token=<secret>`. The client captures the fragment before redirecting to auth, scrubs it from history, and keeps the pending invitation in tab-scoped storage for sign-in, registration and verification. Use a clean same-origin return route and clear the pending token on completion, explicit cancellation, or terminal failure. If storage is unavailable after an auth redirect, ask the recipient to reopen the original link. Keep link routes out of analytics and use a no-referrer policy.
- Serialize create, replace, disable and accept with the workspace policy write in MongoDB. In the acceptance transaction, lock the current session and workspace, recheck the matching active generation and expiry, then check membership and capacity. A new member gets a fresh membership grant ID, and the membership, count, policy and audit write commit together. Existing active members keep their role. Revoked rows fail the public-link path. Apply the existing unique workspace/user membership index and check current access before returning idempotent acceptance results.
- Ensure workspace suspension and deletion block further preview and acceptance. Include the new record in workspace deletion cleanup and audit create, replace, disable and successful first joins without storing secrets. Rate-limit preview and acceptance by actor and IP, and use generic invalid-link errors for unavailable workspaces.

## Implementation sequence

1. **Remove manual entry.** Remove the dashboard code-entry form and issue clickable recipient-bound emails using the worker’s configured app origin. Keep the existing acceptance URL and email verification and password reset flows usable during the transition. Previously delivered code-only emails require an admin to send a new invitation.
2. **Publish contracts and indexes.** Add the link-management, preview and acceptance schemas and error behavior in `packages/contracts`. Register the Mongo model and indexes through the existing database index service. Document the API and key configuration before enabling any admin controls.
3. **Implement server logic.** Add the owner/admin management guard and invite-link operations to tenancy. Reuse session locking, workspace policy serialization, idempotency, rate limits and audit recording. Implement preview, acceptance, expiry and workspace cleanup. Add a dedicated admin-authorized restore action if previously revoked accounts need re-entry after legacy invitations are retired.
4. **Build the admin and recipient UI.** Replace the email invitation panel in `CompanyOfficePreview` and `SpaceSettings` with one shared manager. Show **Create link**, **Copy link**, **Replace link** and **Disable link** according to status. Preserve role gating on navigation and direct routes. Add recipient routing and auth continuation in `AuthApp`, distinguish invalid links from capacity errors, and load the workspace through its authorized route after confirmation.
5. **Roll out and retire the old flow.** Provision indexes and deploy the new API before the new client. Once shared links are live, stop issuing new recipient-bound invitations and keep old clickable links redeemable through their existing seven-day expiry. Then remove the old workspace invitation endpoints, code schema and generator, and invitation email job handling after queued work has drained. Keep existing memberships and the verification and password-reset mail flows operational. During the overlap, a rollback can restore the previous admin panel. Once legacy issuance is retired, a rollback must retain the new link API and redemption route for links already shared.

Run `pnpm db:indexes` with the release's API before starting that release on an existing database. Use `LEGACY_WORKSPACE_INVITE_ISSUANCE=true` during a staggered API-first deployment if the old client still needs to issue invitations. Set it to `false` when the shared-link client goes live. Production defaults to `false`, while development and test default to `true` to support legacy regression coverage. Keep legacy redemption enabled until seven days after the last legacy invitation was issued and the queue has drained.

## Acceptance checks

- Owner and admin can create a link, reload and copy the same URL. Members and outsiders receive no token through the UI, a direct route, or the API. A stale admin session cannot rotate or disclose the link after demotion.
- One copied link works for two different verified people, including one signed out and one registering. Open it from a separate browser or WhatsApp and verify login, registration, verification and refresh resume the correct invitation. A crawler or link preview creates zero memberships.
- Repeat submission and concurrent redemption by the same person result in one membership. Two recipients racing for the last available slot result in one admission. Race disable or replace against acceptance and check that the transaction order determines which action takes effect first.
- Existing members keep their role and count. A removed member holding the link cannot regain access. Full, suspended and deleted workspaces and malformed, expired and replaced links have the specified behavior.
- The UI exposes no invitation-code input. New recipient-bound mail links work during migration, the old accept path shuts down after the compatibility window, and email verification and password reset codes continue to work.
- Check route keyboard navigation, copy feedback, token redaction, audit events, and workspace deletion. Run contract and API integration tests, the browser suite, and one live acceptance test against a disposable workspace with both an admin and a recipient.
