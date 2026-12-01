# Outbox events

Status: initial outbox implemented; provider/key/recovery gates pending · Updated: 2026-11-08 · Target: M1


Initial backend scope is now described by the [implemented auth/company API guide](../../contracts/AUTH_AND_ROLES_API.md). Existing plan fields below retain their draft status where not covered by that implementation; production/provider/recovery acceptance remains separate.

## Responsibility

Commit required asynchronous delivery with its business mutation.

- Owning module: Jobs / domain services.
- State location: MongoDB: outbox.
- The implemented data section reflects current persistence; future interfaces remain planned. Apply the [baseline](../../README.md#source-precedence) and [cross-cutting rules](../../architecture/README.md#shared-invariants).

## Implemented data

Source: [server-only outbox model](../../../packages/delivery/src/outbox.ts) and [transactional issuer](../../../apps/api/src/modules/identity/delivery/outbox.service.ts).

- `_id`, `subjectId`, `kind`
- `payload`: nullable encrypted object with `iv`, `tag`, `ciphertext`, `keyVersion`
- `state (pending, queued, delivered, expired, failed)`, `attempts`
- `expiresAt`, `cleanupAt`, `createdAt`, `deliveredAt`
- `deliveryProvider`, `deliveryStartedAt` pin a mail transport and its first send attempt across worker restarts.

There is no operationId/availableAt/direct workspaceId field. Durable command fingerprints/results live in operations. subjectId identifies the owning user or invitation; any future tenant-facing status path must validate the owning invitation/workspace relationship. Key rotation/store choice and actual provider/queue fault evidence remain CP04/CP10 work. Metadata cleanup TTL is seven days after expiry; delivery/expiry purges encrypted secrets earlier.

## Relationships

- [Auth Tokens](../auth-tokens/README.md)
- [Invitations](../invitations/README.md)
- [Jobs](../jobs/README.md)
- [Audit Events](../audit-events/README.md)

## Invariants and lifecycle

- Business mutation and outbox insert share one transaction.
- Dispatcher uses stable job IDs; unknown commit outcomes reconcile by operation/event ID.
- Queue contains IDs only; email secrets are encrypted with restricted keys and purged on delivery/expiry.
- Standard SMTP retries use a stable `Message-ID` for the same outbox record. SMTP delivery is at least once: a lost acknowledgement or failed database update can cause a duplicate with the same single-use code. Standard SMTP has no guaranteed server-side idempotency.
- The optional Resend API transport uses the outbox ID as the idempotency key and preserves the request body for retries with the same sender configuration. Automatic retries stop before the provider's 24-hour window expires. A record outside that window fails and its payload is cleared. Reconcile against provider records before issuing a replacement through the supported resend or invitation flow. [Resend idempotency contract](https://resend.com/docs/dashboard/emails/idempotency-keys)
- Keep the provider account and sender configuration stable until its pending sends have drained. Existing attempted rows from before provider pinning belong to SMTP. A retry with a different provider fails without sending.
- Urgent revocation and world movement never wait on outbox.

## Interface outline

- Internal dispatcher/worker interfaces only.
- Owner-facing delivery status must use safe fields and avoid secret payloads.

## Planning question

Choose encryption-key storage and email provider; define retention for delivery metadata.

## Next work

See [implementation plan](PLAN.md), [milestones](../../planning/ROADMAP.md) and [decision register](../../decisions/README.md).
