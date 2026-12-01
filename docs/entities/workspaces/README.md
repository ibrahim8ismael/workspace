# Workspaces

Status: owner/member settings, configurable room-count maps, and owner-initiated full workspace deletion implemented · Updated: 2026-11-30 · Target: pilot


Initial backend scope is now described by the [implemented auth/company API guide](../../contracts/AUTH_AND_ROLES_API.md). Existing plan fields below retain their draft status where not covered by that implementation; production/provider/recovery acceptance remains separate.

## Responsibility

Define the customer-company tenant boundary for office configuration and collaboration. The owner accepted one company/workspace/office for MVP on 2026-11-08. A future parent organization/multiple-workspace hierarchy requires a separate decision; see the [B2B SaaS plan](../../product/B2B_SAAS.md).

- Owning module: Workspaces.
- State location: MongoDB: workspaces.
- Fields below describe the current stored model; interface additions and remaining work retain their stated planned status. Apply the [baseline](../../README.md#source-precedence) and [cross-cutting rules](../../architecture/README.md#shared-invariants).

## Implemented data

Source: [owning model](../../../apps/api/src/modules/tenancy/tenancy.models.ts).

- `_id`
- `name`
- `slug`
- `ownerId`
- `status (active, suspended)`
- `policyVersion`
- `revision` (monotonic settings revision; defaults to 0 for existing records)
- `memberCount`
- `createdAt`

The `deleting` status immediately closes tenant access. The API background cleanup then removes invitations, join tickets, memberships, office maps, channel and direct messages, and idempotency results before deleting the workspace and decrementing the owner's quota. Deletion jobs retain status for 30 days, and the audit event remains under the existing restricted audit retention policy. Workspace IDs are never reused. A deleted slug becomes available after cleanup finishes. Layout operation snapshots recorded after deployment, or replayed and scoped afterward, are purged with the workspace. Historic layout retry records contain no tenant identifier and expire within the existing 30-day retention window. They cannot be replayed after workspace access is revoked. Backups retain their configured retention, and restore reconciliation must reapply deletion events before access is reopened. Three owned workspaces/user and thirty members/workspace are implemented starting quotas, not measured capacity or commercial entitlements. The office record stores its immutable `mapVersion`; generated workspace map versions encode the selected 1–100 room count and deterministic geometry hash. The detail API projects the current count without storing duplicate room-count state.

## Relationships

- [Users](../users/README.md)
- [Memberships](../memberships/README.md)
- [Invitations](../invitations/README.md)
- [Offices](../offices/README.md)
- [Audit Events](../audit-events/README.md)

## Invariants and lifecycle

- One owner per workspace; ownerId and owner membership must agree transactionally.
- Creation establishes workspace, owner membership, selected office map, office reference and ownedWorkspaceCount atomically. The current web form submits five rooms by default; legacy API clients that omit `roomCount` retain the established Vivo layout.
- Renaming keeps the workspace ID and slug stable. Owner mutations compare an expected settings revision and use scoped idempotency records.
- Room-count changes are owner-only, preserve index-based IDs for retained rooms, fence office admission, and require an empty runtime so every client uses the same collision and rendered geometry. Existing static layouts remain until an owner changes the count.
- Member views show only the safe member projection and can leave after confirmation. Owners use existing invite/revoke/remove/transfer operations from Space settings; transfer retains the recent-password proof requirement.
- Provisional limits: 30 members/workspace and 3 owned workspaces/user; conditional counters enforce concurrency.
- Resource lookups include tenant scope; slug alone is never authorization.
- Customer ownership is separate from platform operations privileges. A user may have independent memberships in several customer tenants.
- Only the current owner can request full workspace deletion from `/account/profile`. The API checks ownership transactionally, revokes every active membership, and changes status to `deleting`; the API background task performs retryable cleanup. Users keep their accounts and independent memberships in other workspaces.
- Existing office sessions and media permits drain for up to ten seconds before physical cleanup. New workspace API requests and office admissions are denied immediately.
- Capacity quotas are provisional engineering limits, not commercial subscription entitlements.

## Interface outline

- POST /api/workspaces; GET /api/workspaces and /api/workspaces/:workspaceId; PATCH `/api/workspaces/:workspaceId` for revision-safe name updates.
- GET `/api/workspaces/owned`; DELETE `/api/workspaces/:workspaceId` starts owner-only deletion and returns a job ID. GET `/api/workspaces/deletions` and `/api/workspaces/deletions/:deletionId` return the current owner's deletion jobs.
- PATCH `/api/workspaces/:workspaceId/offices/:officeId/rooms` updates generated room count for the selected workspace only.
- `/companies/:workspaceId/settings` is the member and owner settings surface; Account security remains separate.

## Next work

See [implementation plan](PLAN.md), [API contract](../../contracts/AUTH_AND_ROLES_API.md), [HTTP routes](../../contracts/HTTP.md), [milestones](../../planning/ROADMAP.md) and [decision register](../../decisions/README.md).
