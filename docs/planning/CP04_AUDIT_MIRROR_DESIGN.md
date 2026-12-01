# CP04.5b–c — Independent audit mirror design and local outbox

Status: transactional outbox and HTTPS dispatcher implemented. Independent archive configuration and recovery acceptance are pending.

This work follows the [audit entity boundary](../entities/audit-events/README.md) and [recovery runbook](../operations/README.md#safe-backup-restore-procedure). Audit mirroring is independent of mail delivery. Enable it using the [audit mirror Compose profile](../../infra/deploy/README.md#independent-audit-mirror) after an archive operator has provisioned and verified the destination.

## Current boundary

`AuditService.record` stores successful security mutations in MongoDB `audit_events` and adds an `audit_mirror_outbox` row in the same transaction. Both use the same stable UUID event ID. The outbox stores the versioned projection and its digest. The audit record retains its thirty-day TTL. The API request ID is outside the projection, which covers committed mutations. Both MongoDB collections belong to the application backup domain. Independent recovery uses the external archive.

## Receiver contract

The dispatcher sends `PUT <AUDIT_MIRROR_URL>/<eventId>` with `Authorization: Bearer <credential>` and a JSON body containing the ordered projection below and `digest`. The archive must enforce TLS, authenticate the credential, verify the schema, event ID and digest, and durably create an immutable item keyed by the event ID. A valid acknowledgement is HTTP `201` for a new item or `200` for an identical retry, with the JSON body `{ "eventId": "<uuid>", "digest": "<sha256-hex>" }`. Return `409` for an existing ID with different bytes and preserve the original record. Limit application credentials to this write endpoint and give recovery operators separate read access.

The dispatcher verifies the local digest before sending, disallows redirects, and checks the acknowledgement against the original ID and digest. It runs outside the business transaction. Delivery is at least once and the receiver must deduplicate by event ID. Keep audit payloads, credentials and provider response bodies out of logs.

Stable IDs and digest checks provide tamper evidence at the individual event level. The projection is ordered as `schemaVersion`, `eventId`, `occurredAt`, `actorId`, `workspaceId`, `action`, `targetId`. The digest is the lowercase hex SHA-256 of the UTF-8 compact JSON for these fields with those keys in order. `occurredAt` uses ISO UTC with milliseconds.

## Event projection

The first mirror version should preserve the current meaning and avoid turning this into general activity tracking:

| Field | Source / rule |
| --- | --- |
| `schemaVersion` | Required, explicit integer; incompatible changes use a new version |
| `eventId` | Current audit `_id`; stable across retries |
| `occurredAt` | Current `createdAt`, UTC |
| `actorId` | Current opaque user UUID |
| `workspaceId` | Current nullable opaque workspace UUID |
| `action` | Current allowlisted mutation action |
| `targetId` | Current opaque target ID |
| `digest` | SHA-256 of canonical versioned event bytes, excluding the digest field |

Never mirror passwords, password hashes, session or CSRF secrets, invitation/reset/verification tokens, message content, raw request bodies, or email addresses. The mirror records successful transactional changes, not denied login attempts. If abuse investigations later need denied-event evidence, scope it as a separate event taxonomy with explicit data-minimization and retention review.

## Delivery and recovery behavior

1. The security mutation transaction inserts the local audit record and its mirror-outbox row. Transaction rollback removes both.
2. The dispatcher retries pending rows, including rows created before the dispatcher was introduced. Errors schedule persisted exponential retries from five seconds up to one hour. Pending rows have no TTL, so an outage preserves all unsent evidence. Investigate repeated integrity alerts with the archive operator.
3. A matching durable acknowledgement sets `acknowledgedAt` and a thirty-day local receipt TTL. A lost acknowledgement causes a replay with the same event ID and bytes.
4. Monitor dispatcher status logs for pending count, oldest pending age, delivery attempts and acknowledgements. Alert on an integrity conflict or on a sustained backlog above the operator's lag budget. Configure separate archive retention to cover at least the oldest restorable backup plus reconciliation time.
5. During restore, keep restored identities and tenant access suspended. Compare the backup timestamp with the independent archive, reconcile post-backup password/session/membership/suspension mutations, invalidate restored credentials and reopen only reconciled access. Keep access suspended for missing intervals pending manual review. Follow the [recovery runbook](../operations/README.md#safe-backup-restore-procedure).

Recommended outage posture: retain local transactional evidence in the outbox and retry; do not silently discard or mark an event delivered. A mirror outage does not itself prove Mongo's committed record was lost. However, a restore or recovery must not proceed as complete while required mirror intervals are missing. The owner must set the maximum tolerable mirror lag, alert path, and whether selected high-risk mutations should be blocked after that limit. This design does not silently choose a fail-open duration.

## Decisions required before implementation

| Choice | Recommendation to evaluate | Trade-off / required owner input |
| --- | --- | --- |
| Independent destination and trust boundary | Append-only storage in a separately administered account/security boundary | Select an existing platform/account and grant narrowly scoped create/read access; this may add cost and egress |
| Retention and immutability | Retain longer than the oldest restorable backup plus reconciliation window; prevent ordinary application-role deletion | Owner supplies retention period, legal/privacy constraints, and lock mode; do not assume the current thirty-day TTL is sufficient |
| Mirror outage policy | Durable retry/outbox; restore remains suspended until caught up; alert on lag | Owner sets lag budget, recipients and whether to block selected security mutations after it |
| Event schema | Versioned allowlist, stable ID, target type, optional request ID and digest | Confirm whether request IDs are needed and which action/target mappings must be included |
| Access and key ownership | Application can create but cannot list/delete immutable history; recovery operators have separately audited read access | Name the operational owner and define encryption-key rotation and break-glass procedure |

Before enabling the profile, assign an archive owner, confirm independent retention/immutability and credential rotation, configure alerts, and run the restore drill with the selected provider. The dispatcher preserves current security-mutation availability during destination outages.

## Acceptance tests

- Business mutation, audit row, and mirror outbox commit or roll back together.
- Retry after timeout, duplicate acknowledgement, dispatcher restart and duplicate delivery produce one immutable event ID with matching bytes.
- Conflicting bytes for an existing event ID fail closed and alert without overwriting.
- Storage outage retains the event and increments bounded retry state; no secret or event payload enters logs.
- Independent access controls prevent the application role from changing/deleting acknowledged archive entries.
- Backup restore with post-snapshot password reset, session revocation, membership removal, and a missing mirror interval keeps affected identities suspended until reconciled.
- Retention and key rotation are exercised in the selected provider's staging environment.

Local integration tests cover transaction rollback, dispatch after an outage, lost and invalid acknowledgements, idempotent retries and receipt retention. Independent provider access controls, retention, key rotation and backup restore require acceptance in the selected archive environment.
