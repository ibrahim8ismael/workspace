# Backend API

NestJS API, company authorization, office admission and Socket.IO runtime. The browser currently connects account/company flows and the company-scoped Commons office through same-origin HTTP and Socket.IO. The supplied OpenOfficeForAll UI remains to be migrated to these adapters. Backend/API unit and integration tests do not require Docker; the full live browser E2E uses the local Compose stack.

## Configure and run

Use Node 24.18+ (24.x) and pnpm 10.33.0. Copy the root `.env.example` to an ignored `.env`, then configure:

- `MONGODB_URI`: a reachable transaction-capable MongoDB replica set or compatible sharded cluster. Standalone MongoDB is rejected. There is no production memory fallback.
- `OUTBOX_ENCRYPTION_KEY`: canonical base64 encoding of 32 random bytes (`openssl rand -base64 32`). Keep it stable and identical for API/worker; protect it outside Git.
- `APP_ORIGIN`: the exact allowed origin, without a trailing slash/path. Production requires HTTPS. No credentialed cross-origin allowance is configured.

```sh
pnpm install --frozen-lockfile
pnpm db:indexes
pnpm dev:api
```

`db:indexes` only creates missing declared indexes; it does not drop or synchronize away existing indexes. The API validates required uniqueness indexes at startup. `DB_AUTO_INDEX=true` is available only for isolated development/test environments and is rejected in production. HTTP defaults to loopback port 3000. `GET /api/health/live` is public process liveness, not media/readiness evidence.

See [backend API guide](../../docs/contracts/AUTH_AND_ROLES_API.md) for routes, headers, cookie behavior and examples.

## Live meeting invitations

The `/office` realtime protocol admits an eligible, available member automatically when they enter an unlocked fixed meeting zone, and removes them when they leave. A manual `meeting:leave` suppresses re-admission until that member exits the room. Locks, room approvals, capacity, availability, active calls, invitations and one-conversation-at-a-time rules remain enforced. The legacy `meeting:join` command remains accepted for compatible clients; physical presence owns ordinary admission. Only an active meeting member can invite another available member in the same office, and the recipient must still accept before invitation movement starts. Pending invitations expire after 60 seconds and do not reserve capacity. Each recipient can have one pending or arriving invitation. A new invite conflicts while the member is already handling one. Accepted movement has a separate 120-second travel deadline; cancellation, disconnect, obstruction or destination loss stops the route and reports a reason.

The server checks destination capacity at acceptance and again at arrival, then updates all office clients from the same authoritative movement state. Nearby conversations form automatically for eligible, available participants in the same logical room and existing proximity radius; a member can still leave a conversation, which suppresses pairing until proximity eligibility resets. Meeting members and active invitation travellers remain excluded from proximity pairing. Meeting zones cap at 20 participants. This is a meeting-only limit: proximity groups remain capped at six. The current meeting policy uses the office's existing membership authorization; it does not add per-room access lists. Joining, accepting or arriving does not itself request microphone capture. A fixed meeting keeps its media room identity for its lifetime: roster revisions update the guarded permit set, and a newly admitted member becomes media-ready only after policy installation. Meeting audio uses the guarded media-policy installation and token path.

## Checks

`pnpm test:api` builds shared/server packages and runs real HTTP/Mongo transaction tests plus security primitive checks. It uses a temporary MongoDB 8.2.6 replica set downloaded into the ignored `.cache/mongodb-binaries` directory, then stops it. This is real MongoDB, not an auth mock, and does not use Docker. No SMTP message is sent during tests.

`pnpm check` includes backend tests alongside formatting, lint, typechecking, shared-map tests and all workspace builds.

## Scope

Implemented: pending registration, password-bound verification, mailbox recovery, login, opaque cookie sessions, CSRF/Origin checks, session rotation/revocation/extension, password change, Mongo-backed abuse budgets, company owner/member authorization, recipient-bound invitations, atomic ownership transfer and exact capacity counters. Audit events and encrypted transactional mail outbox records are committed with domain mutations.

Email delivery requires separately configuring and explicitly starting the SMTP/BullMQ worker. SMTP provider delivery, production proxy behavior, independent audit/recovery mirroring, full compromised-password datasets, distributed load targets, deployment-level media authorization and LiveKit grant issuance are not established by local API tests. The browser `ApiClient`/`OfficeClient` currently connect account/company, office bootstrap/tickets and the `/office` Socket.IO gateway; the supplied UI migration is tracked separately. No platform-superadmin endpoint was added.
