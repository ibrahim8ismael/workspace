# Workspaces implementation plan

Status: owner/member settings and configurable generated office layouts implemented; wider release gates remain open · Updated: 2026-11-19 · Target: pilot

Implementation boundary: [current API and limitations](../../contracts/AUTH_AND_ROLES_API.md), [completion plan](../../planning/PROJECT_COMPLETION_PLAN.md) and [CP00 progress](../../planning/IMPLEMENTATION_PROGRESS.md). Checked implementation tasks describe existing code, not production acceptance.

## Implementation tasks

- [x] Record owner acceptance (2026-11-08): one company/workspace/office and verified-user self-service creation. D13 lifecycle remains separate.
- [ ] Specify workspace suspension/resumption and export policy; keep platform privileges separate from customer roles.
- [x] Implement owner-only full workspace deletion from `/account/profile`, transactionally revoke tenant access, and retry scoped data cleanup through the API background cleanup.
- [x] Preserve workspace audit evidence, retain deletion job status for 30 days, release the owner quota after physical cleanup, and allow slug reuse after cleanup.

- [x] Implement create/list/detail DTOs and slug validation/uniqueness.
- [x] Implement transactional creation with counters and scoped idempotent result lookup.
- [x] Implement owner-only invitations/removal and transactional ownership transfer.
- [x] Implement revision-safe owner rename, owner/member settings, member directory, leave, and existing invitation/removal/transfer actions.
- [x] Let workspace creators choose a room count and owners change it later without changing other workspace maps.
- [x] Commit safe security audit records with company mutations.
- [x] Add owner/member settings UI; destructive membership actions use confirmation and server-side policy checks.

## Acceptance criteria

These are full acceptance checks. Local backend subsets are recorded in [auth evidence](../../planning/AUTH_IMPLEMENTATION_EVIDENCE.md); unchecked items do not imply a full release pass.

- [ ] Concurrent creation cannot exceed owned-workspace quota.
- [ ] Cross-tenant resource substitution is rejected.
- [ ] Owner transfer never leaves two owners or no owner.

## Dependencies and completion

- Follow the relationships and invariants in the [entity specification](README.md).
- Resolve: Account for deletion audit records and completed deletion jobs during backup restoration. Verify old tenant access remains blocked before reopening traffic.
- Before starting, freeze relevant runtime DTOs and error behavior in [HTTP](../../contracts/HTTP.md) / [realtime](../../contracts/REALTIME.md) contracts.
- Completion requires code references, relevant check results and unresolved limitations in the [acceptance register](../../planning/ACCEPTANCE.md). No milestone is complete from documentation alone.
