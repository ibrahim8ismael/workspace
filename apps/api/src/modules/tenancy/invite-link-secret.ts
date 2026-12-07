import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export function inviteLinkKey(rootKey: string) {
  return createHmac('sha256', Buffer.from(rootKey, 'base64'))
    .update('gather:workspace-invite-link:v1')
    .digest();
}

export function sealInviteLink(token: string, key: Buffer, scope: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(scope));
  const encrypted = Buffer.concat([cipher.update(token), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openInviteLink(sealedToken: string, key: Buffer, scope: string) {
  const payload = Buffer.from(sealedToken, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString();
}
