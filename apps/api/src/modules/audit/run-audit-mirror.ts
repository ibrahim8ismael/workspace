import 'reflect-metadata';
import { setTimeout as sleep } from 'node:timers/promises';
import { createConnection } from 'mongoose';
import { AuditMirrorDispatcher } from './audit-mirror-dispatcher.js';
import { AuditService } from './audit.service.js';

async function run() {
  const uri = process.env['MONGODB_URI'];
  const destination = process.env['AUDIT_MIRROR_URL'];
  const token = process.env['AUDIT_MIRROR_TOKEN'];
  if (!uri || !destination || !token) {
    console.error('Audit mirror requires MONGODB_URI, AUDIT_MIRROR_URL, and AUDIT_MIRROR_TOKEN');
    process.exitCode = 1;
    return;
  }
  const shutdown = new AbortController();
  process.once('SIGINT', () => shutdown.abort());
  process.once('SIGTERM', () => shutdown.abort());
  const connection = createConnection(uri, { autoIndex: false, serverSelectionTimeoutMS: 5_000 });
  try {
    await connection.asPromise();
    const outbox = new AuditService(connection).mirrorOutbox;
    const dispatcher = new AuditMirrorDispatcher(outbox, destination, token);
    let nextStatus = 0;
    let acknowledged = 0;
    let attempted = 0;
    while (!shutdown.signal.aborted) {
      const result = await dispatcher.dispatch(shutdown.signal);
      acknowledged += result.acknowledged;
      attempted += result.attempted;
      if (Date.now() >= nextStatus) {
        const pending = { state: 'pending' } as const;
        const [pendingCount, oldest] = await Promise.all([
          outbox.countDocuments(pending),
          outbox.findOne(pending).sort({ createdAt: 1 }).select('createdAt').lean(),
        ]);
        console.info('Audit mirror status', {
          acknowledged,
          attempted,
          pendingCount,
          oldestPendingAgeMs: oldest ? Math.max(0, Date.now() - oldest.createdAt.getTime()) : 0,
        });
        nextStatus = Date.now() + 60_000;
        acknowledged = 0;
        attempted = 0;
      }
      if (!shutdown.signal.aborted && result.attempted === 0) {
        await sleep(5_000, undefined, { signal: shutdown.signal });
      }
    }
  } finally {
    await connection.close();
  }
}

try {
  await run();
} catch (error) {
  if (!(error instanceof Error && error.name === 'AbortError')) {
    console.error(
      'Audit mirror stopped. Check database connectivity and dispatcher configuration.',
    );
    process.exitCode = 1;
  }
}
