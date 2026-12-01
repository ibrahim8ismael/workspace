# System HTTP API plan

Auth and company APIs are implemented in the initial backend. The [auth and roles reference](AUTH_AND_ROLES_API.md) defines their exact existing behavior. Proposed additions below belong to the [system backend implementation plan](../planning/BACKEND_SYSTEM_IMPLEMENTATION.md). Office events and media control have separate [Socket.IO](REALTIME.md) and [LiveKit](MEDIA.md) contracts.

CP01 freezes the first shared office v1 schemas and technical interface semantics in [OFFICE_V1.md](OFFICE_V1.md). Existing auth/company routes remain implemented; proposed office/profile routes below do not become implemented because their schemas now exist.

## Shared contract

- Browser routes below have the `/api` prefix. Use same-origin HTTPS, the existing opaque host-only session cookie, private `no-store` responses, and session-bound CSRF, exact `APP_ORIGIN` and JSON for mutations. Anonymous auth bootstrap uses its existing bounded binding and required headers.
- Validate params, bodies and safe responses with strict Zod schemas from `packages/contracts`. Use opaque UUIDs, UTC ISO timestamps, explicit enum/range/size checks and allowlisted response fields. Resolve the actor from current server state and check the full resource parent chain before revealing tenant data.
- Preserve the existing `{ error: { code, message, requestId } }` response and status conventions. Use `400` for invalid input, `401` for invalid sessions, `403` for policy/Origin/CSRF denial, `404` for absent or mismatched scoped resources, `409` for state/version conflicts, `413` for oversized bodies, `415` for unsupported content type, `429` for throttling and `503` for unavailable authoritative dependencies. Keep enumeration-sensitive flows generic and use the existing `Retry-After` convention for throttling.
- Preserve existing idempotency requirements. For new durable commands, specify actor/tenant/operation key scope, request fingerprint and stable result on retry where required. Session/ticket/media secrets stay out of generic idempotency storage. Fresh ticket/grant retries are rate-limited and reauthorized. Audit security mutations with safe metadata.

## Existing response contracts

CP01 adds strict runtime schemas for the current auth/company projections in `packages/contracts/src/http/responses.ts` and safe current HTTP errors in `packages/contracts/src/errors.ts`. These are exported validation contracts exercised against real HTTP responses; the API has not gained an automatic response interceptor. CP03 implements office discovery, bootstrap and one-use ticket issuance against the trusted Commons manifest. Its internal consumer checks current policy transactionally. CP05 adds realtime admission.

## Implemented routes

Paths are shown relative to `/api`. The linked reference supplies status codes, exact request shapes, CSRF bootstrap headers, token handling and idempotency rules. Implementation status describes available code. Hosted provider and deployed-origin checks remain in the [acceptance register](../planning/ACCEPTANCE.md).

| Method and path | Actor and operation |
| --- | --- |
| `GET /health/live` | Process liveness only |
| `GET /auth/csrf` | Safe anonymous or authenticated browser bootstrap |
| `POST /auth/register` | Pending account registration |
| `POST /auth/verify-email` | Single-use six-digit verification bound to the registering browser; rotates into an authenticated session |
| `POST /auth/resend-verification` | Generic verification request limited to the browser-bound pending account |
| `POST /auth/forgot-password` | Generic recovery request |
| `POST /auth/reset-password` | One-use email-scoped six-digit password reset and invalidation of old sessions |
| `POST /auth/login` | Verified active account, rotated session/CSRF |
| `GET /auth/me` | Current authenticated account |
| `GET /auth/sessions` | Current account's safe session list |
| `DELETE /auth/sessions/:sessionId` | Revoke one session owned by the actor |
| `POST /auth/logout` | Revoke current session |
| `POST /auth/logout-all` | Revoke account sessions and outstanding auth-token generations |
| `POST /auth/change-password` | Own account with recent proof |
| `POST /auth/reauthenticate` | Verify current password and rotate session/CSRF |
| `POST /auth/session/extend` | Explicit idle extension within absolute expiry |
| `POST /workspaces` | Verified active account creates a tenant, owner membership and office within quota |
| `GET /workspaces` | Current tenant memberships and independent roles |
| `GET /workspaces/owned` | Signed-in user lists all active workspaces they own |
| `DELETE /workspaces/:workspaceId` | Current owner starts full workspace deletion with CSRF and idempotency key; returns 202 after revoking tenant access |
| `GET /workspaces/deletions` | Signed-in owner resumes pending deletion jobs |
| `GET /workspaces/deletions/:deletionId` | Original owner checks deletion status |
| `GET /workspaces/:workspaceId` | Current member/owner reads selected company |
| `PATCH /workspaces/:workspaceId` | Owner renames with `name` + `expectedRevision`; transaction-scoped idempotency; conflicts do not overwrite a newer name |
| `GET /workspaces/:workspaceId/members` | Current member/owner reads safe directory |
| `PATCH /workspaces/:workspaceId/offices/:officeId/rooms` | Owner updates generated room count with `roomCount` + `expectedRevision`; rejects while anyone is connected, then rotates the immutable map version |
| `GET /workspaces/:workspaceId/offices/:officeId/messages` | Current workspace member reads the latest 100 unexpired messages from that exact office |
| `POST /workspaces/:workspaceId/offices/:officeId/messages` | Current workspace member sends to General through the legacy alias; scoped idempotency, 60/minute budget and 90-day retention |
| `GET /workspaces/:workspaceId/invitations` | Current owner lists safe invitation metadata |
| `POST /workspaces/:workspaceId/invitations` | Current owner issues recipient-bound invitation through outbox |
| `DELETE /workspaces/:workspaceId/invitations/:invitationId` | Current owner revokes a scoped pending invitation |
| `POST /invitations/accept` | Matching verified recipient redeems an invitation once |
| `DELETE /workspaces/:workspaceId/members/:userId` | Current owner removes an active non-owner member |
| `POST /workspaces/:workspaceId/leave` | Current member leaves. Owner transfers first |
| `POST /workspaces/:workspaceId/transfer-ownership` | Current owner with recent proof transfers to an eligible existing member |

## Office admission and remaining MVP additions

| Stage | Method and path | Request/result | Authorization and behavior |
| --- | --- | --- | --- |
| M2 | `GET /workspaces/:workspaceId` | Implemented detail adds `officeId`, `revision`, and `roomCount`; create/list DTOs stay unchanged | Current workspace member |
| M2 | `GET /workspaces/:workspaceId/offices/:officeId` | Return `{ officeId, workspaceId, mapVersion, protocolVersion, manifest }`, with generated geometry for workspace maps | Scoped membership. Return `office_not_ready` for missing or unapproved map configuration |
| M2 | `POST /workspaces/:workspaceId/offices/:officeId/join-ticket` | `{ mapVersion, protocolVersion }` → `201 { ticket, expiresAt }` | Implemented in CP03. Recheck current session and membership inside the write. 30-second maximum, capped by session expiry, one-use, bound to the API office epoch and active grant |
| M2 | `POST /workspaces/:workspaceId/offices/:officeId/takeover-reference` | `{ participationId }` → `201 { reference, expiresAt }` | Implemented in CP05.4b. Issue a short-lived reference only for the caller's current participation, bound to the same session, active grant, workspace, office and epoch |
| M2 | `POST /workspaces/:workspaceId/offices/:officeId/join-ticket/takeover` | `{ mapVersion, protocolVersion, reference }` → `201 { ticket, expiresAt }` | Implemented in CP05.4b. Consume the reference once and recheck the exact target at reservation. Ordinary join-ticket issuance never evicts an existing tab |
| M2 | `PATCH /auth/me/profile` | Strict nonempty subset of `{ displayName, appearance }`. Return updated safe profile | Actor updates only their account. Use a bounded display name and IDs from the approved appearance catalog. The office runtime publishes a safe projection to the actor's authorized office |
| M3 | `POST /conversations/:conversationId/media-token` | `{ participationId, conversationVersion }` → `200 { serverUrl, token, expiresAt, conversationVersion, generation }` | Check that the referenced live participation belongs to the same session and current conversation. Resolve tenant, generation, identity and publish sources server-side and install the exact current permit before signing. See [media contract](MEDIA.md) |
| M4 | `PATCH /workspaces/:workspaceId` | Implemented name update with explicit revision and idempotency semantics | Current owner; policy is rechecked in the transaction. Recent password proof remains required for ownership transfer |
| M5 | `GET /health/ready` | Minimal readiness status for ingress/operations | Restricted probing. Distinguish API/world readiness from media availability so a media outage does not create an unguarded route |

The [office admission plan](../planning/OFFICE_ADMISSION_IMPLEMENTATION.md) gives the bootstrap and ticket implementation details. The takeover flow is a separate explicit route, with bounded one-use references tied to the current session and grant. Session logout/rotation, password reset, account/workspace suspension and membership removal feed the live revocation path.

Settings mutations return `409 revision_conflict` for a stale expected revision. Room-count changes return `409 office_in_use` while any participant is connected; neither conflict mutates the workspace or office map.

Company switching uses the existing workspace list and scoped requests, with the selected company explicit in the caller's context. Owner initiated full workspace deletion is available from `/account/profile`; tenant access is revoked at request time, then the API background cleanup removes scoped records and releases the owner quota. Deletion jobs and audit evidence have defined retention. Workspace slugs become reusable only after cleanup completes. Suspension/resumption authority and export remain open lifecycle decisions. The customer owner role alone grants no operational access.

## Private interfaces and deferred surfaces

| Surface | Boundary |
| --- | --- |
| LiveKit webhook | Private `POST /api/internal/media/livekit/webhook`. Validate the original raw body and LiveKit signature, deduplicate event IDs and use events for reconciliation only. The API route is machine-authenticated; Caddy rejects `/api/internal/*` and `/api/media/internal/*` before its public API proxy |
| Guard and supervisor | Private machine-auth policy pull, installed-version acknowledgement and revoke/shutdown controls. Contract and failure behavior are in the [media plan](MEDIA.md) |
| Mail, jobs, audit | Transactional MongoDB outbox and restricted audit writes, stable BullMQ job IDs and private operational metrics/recovery. No generic browser CRUD for credentials, tokens, jobs, audit evidence or media permits |
| Static resources | Approved immutable map/asset versions are served through manifest references. Live presence, seats, meetings and conversations use [Socket.IO](REALTIME.md) |
| Deferred or conditional | Map override writes require D08. Attachments, nearby/meeting chat, channel CRUD, calendar, desk assignment, billing, recording and enterprise identity have no MVP HTTP routes. General/Social channels and private DMs are implemented; see [chat messages](../entities/chat-messages/README.md) |

Before shipping a route, record owner, request/response schema, error and retry behavior, limit, applicable audit action and tests for success, invalid input, denied actor, crossed IDs and concurrent mutation where relevant. Use the [acceptance register](../planning/ACCEPTANCE.md) to record actual evidence.

## Space messaging (Issue #17)

Under `/api/workspaces/:workspaceId/offices/:officeId`, `GET/POST /channels/:channelId/messages` supports `general` and `social`, and `GET/POST /direct-messages/:recipientId/messages` addresses a private conversation with another current space member. The server derives the DM pair from the authenticated actor and validated peer; it does not accept conversation IDs or participant arrays from the caller.

POST uses strict `{ clientMessageId, text }`, CSRF protection and a shared actor/workspace budget of 60 attempts/minute across legacy and scoped routes. Text is trimmed, 1–4000 characters. Retries with the same sender/workspace/office/conversation/key return the original row; changed text returns `409 idempotency_conflict`. History returns at most 100 unexpired messages with a 90-day TTL. Scoped message responses include `scope` (channel ID or the canonical DM pair), and are defined in `packages/contracts/src/http/chat.ts`.

For either scoped GET endpoint, request `?before=latest` for the first page. If `nextCursor` is present, pass it as `?before=<nextCursor>` on the same endpoint to read the next older page. A missing cursor means there are no older unexpired messages at the time of the query. Pages are ordered oldest to newest by timestamp and message ID. The cursor is an opaque position, and the server rechecks workspace and conversation access on each page. An invalid cursor returns `400`. Requests without `before` retain the existing response shape and return the latest page only.

General reuses the legacy `/messages` storage/history; the old routes and projections remain compatible. Run `pnpm db:indexes` to provision the General and Social/DM history indexes before starting the updated API. Invalid channels/self-DMs fail validation; recipients outside active space membership return `404 not_found`; actors lacking membership receive `403 membership_required`. See [message authorization and storage](../entities/chat-messages/README.md).
