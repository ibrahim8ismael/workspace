# Mail and workspace lifecycle worker

Backend-only BullMQ dispatcher/processor for encrypted Mongo outbox messages. It is separate from the API and is never started by `pnpm dev` or installation.

The worker also drains owner-requested workspace deletions. The API marks the workspace unavailable and revokes active memberships transactionally. After a ten-second access-drain window, the worker removes scoped invitations, tickets, office maps, messages and operation results, then deletes the workspace and releases the owner's quota. Cleanup is retryable after partial failure. Completed deletion records remain available to the original owner for 30 days.

Configure `MONGODB_URI`, `REDIS_QUEUE_URL`, `OUTBOX_ENCRYPTION_KEY`, and the selected mail transport. Use the same encryption key as the API. Queue Redis must be a dedicated persistent instance configured with `maxmemory-policy=noeviction`. The worker verifies that setting and needs permission to read it. Provision outbox indexes using `pnpm db:indexes` first.

```sh
pnpm dev:worker
```

For default SMTP, set `SMTP_HOST`, `SMTP_FROM` and a valid TLS arrangement. Port 587/STARTTLS is the default. Use `SMTP_SECURE=true` for implicit TLS (typically port 465). Production requires implicit TLS or required STARTTLS. Set `SMTP_USER` and `SMTP_PASSWORD` if the provider requires authentication. For the optional Resend API, set `MAIL_PROVIDER=resend`, `RESEND_FROM` and `RESEND_API_KEY`.

The dispatcher polls committed outbox records and enqueues stable record IDs only. The processor checks expiry, authenticates/decrypts the payload, sends a plain-text one-time code with backend API instructions, and purges the encrypted secret after delivery. Expired payloads are purged without sending. Failed jobs use bounded retry/backoff; final delivery failure is visible in outbox state. Shutdown closes the worker, queue, Redis, Mongo and SMTP resources.

SMTP delivers at least once and reuses the outbox record's Message-ID on retry. A lost acknowledgement can produce duplicate mail containing the same code. The Resend API reuses the outbox ID as a provider idempotency key and bounds automatic retries to the provider's deduplication window. Token redemption and membership creation remain single-use and transactional. A superseded code cannot redeem. See the [outbox retry policy](../../docs/entities/outbox/README.md#invariants-and-lifecycle).

No browser/frontend connection or secret-bearing mail link is introduced. API and worker logs do not print tokens, recipients, passwords, ciphertext payloads or provider exceptions.
