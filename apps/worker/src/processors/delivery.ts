import { decryptMail } from '@gather/delivery';
import type { Model } from 'mongoose';
import type { MailProvider, OutboxRecord } from '@gather/delivery';
import { RESEND_RETRY_WINDOW_MS, type SendMail } from '../providers/mail.js';

export async function deliverOutbox(
  id: string,
  model: Model<OutboxRecord>,
  key: Buffer,
  send: SendMail,
  provider: MailProvider = 'smtp',
) {
  const record = await model
    .findOne({ _id: id, state: { $in: ['pending', 'queued'] } })
    .select('+payload')
    .lean();
  if (!record) return;
  if (record.expiresAt.getTime() <= Date.now() || !record.payload) {
    await model.updateOne(
      { _id: id, state: { $in: ['pending', 'queued'] } },
      { $set: { state: 'expired', payload: null } },
    );
    return;
  }
  try {
    const payload = decryptMail(id, record.payload, key);
    // Rows previously attempted by the legacy worker can only be retried with SMTP.
    const previousProvider = record.deliveryProvider ?? (record.attempts > 0 ? 'smtp' : provider);
    if (previousProvider !== provider) throw new Error('mail_provider_changed');
    const now = new Date();
    const startedAt = record.deliveryStartedAt ?? now;
    const retryUntil =
      provider === 'resend' ? startedAt.getTime() + RESEND_RETRY_WINDOW_MS : Infinity;
    const pending = { _id: id, state: { $in: ['pending', 'queued'] as const } };
    if (now.getTime() >= retryUntil) {
      await model.updateOne(pending, { $set: { state: 'failed', payload: null } });
      return;
    }
    const claimed = await model.updateOne(
      {
        ...pending,
        expiresAt: { $gt: now },
        deliveryProvider: record.deliveryProvider ?? { $exists: false },
      },
      { $inc: { attempts: 1 }, $set: { deliveryProvider: provider, deliveryStartedAt: startedAt } },
    );
    if (claimed.matchedCount !== 1) throw new Error('mail_delivery_state_changed');
    if (Date.now() >= Math.min(retryUntil, record.expiresAt.getTime()))
      throw new Error('mail_delivery_window_elapsed');
    await send(payload, record.expiresAt, id);
    await model.updateOne(
      { _id: id, state: { $in: ['pending', 'queued'] } },
      { $set: { state: 'delivered', payload: null, deliveredAt: new Date() } },
    );
  } catch {
    throw new Error('mail_delivery_failed');
  }
}
