import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { MailPayload, MailProvider } from '@gather/delivery';

export type SendMail = (payload: MailPayload, expiresAt: Date, outboxId: string) => Promise<void>;
type MailSender = { provider: MailProvider; send: SendMail; close: () => void };
export const RESEND_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000 - 60_000;

const mailProviderEnvironment = z.object({
  MAIL_PROVIDER: z.enum(['smtp', 'resend']).default('smtp'),
});
const mailLinkEnvironment = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_ORIGIN: z.url().default('http://localhost:5173'),
  })
  .refine(
    ({ NODE_ENV, APP_ORIGIN }) => {
      const url = URL.parse(APP_ORIGIN);
      return (
        url?.origin === APP_ORIGIN &&
        (url.protocol === 'https:' || (NODE_ENV !== 'production' && url.protocol === 'http:'))
      );
    },
    { path: ['APP_ORIGIN'], message: 'Use the exact app origin with HTTPS in production' },
  );
const resendEnvironment = z.object({
  RESEND_FROM: z.email(),
  RESEND_API_KEY: z.string().regex(/^[A-Za-z0-9_-]+$/),
});
const resendReceiptSchema = z.object({ id: z.string().min(1) });

export const smtpEnvironment = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z.enum(['true', 'false']).default('false'),
    SMTP_REQUIRE_TLS: z.enum(['true', 'false']).default('true'),
    SMTP_USER: z.string().default(''),
    SMTP_PASSWORD: z.string().default(''),
    SMTP_FROM: z.email(),
  })
  .superRefine((env, ctx) => {
    if (
      env.NODE_ENV === 'production' &&
      env.SMTP_SECURE !== 'true' &&
      env.SMTP_REQUIRE_TLS !== 'true'
    )
      ctx.addIssue({ code: 'custom', message: 'Production SMTP requires TLS' });
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Configure SMTP_USER and SMTP_PASSWORD together',
      });
    }
  });

function createSmtpTransport(env: z.infer<typeof smtpEnvironment>) {
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE === 'true',
    requireTLS: env.SMTP_REQUIRE_TLS === 'true',
    ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    logger: false,
    debug: false,
  });
}

export async function verifySmtpConnection(value: unknown): Promise<void> {
  const { MAIL_PROVIDER: provider } = mailProviderEnvironment.parse(value);
  if (provider !== 'smtp') throw new Error('Set MAIL_PROVIDER=smtp for the SMTP check');
  const transport = createSmtpTransport(smtpEnvironment.parse(value));
  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

export function mailContent(payload: MailPayload, expiresAt: Date, appOrigin: string) {
  if (payload.kind === 'invitation') {
    const link = new URL('/invitations/accept', appOrigin);
    link.searchParams.set('token', payload.token);
    return {
      subject: 'Gather Lite: Join a company',
      text: [
        payload.companyName ? `Join ${payload.companyName}` : 'Join a company',
        'Open this link and sign in with the invited email address to join.',
        link.href,
        `Expires: ${expiresAt.toISOString()}`,
      ].join('\n\n'),
    };
  }

  const action = payload.kind === 'verify-email' ? 'Verify your email' : 'Reset your password';
  const codeLabel = payload.token.length === 43 ? 'existing long code' : '6-digit one-time code';
  return {
    subject: `Gather Lite: ${action}`,
    text: [
      action,
      payload.companyName ? `Company: ${payload.companyName}` : '',
      `One-time code: ${payload.token}`,
      `This is your ${codeLabel.toLowerCase()}.`,
      `Expires: ${expiresAt.toISOString()}`,
      `Enter the code in the Gather Lite app to ${action.toLowerCase()}.`,
      `If you did not request this, ignore the message.`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}
export function createMailSender(value: unknown, request: typeof fetch = fetch): MailSender {
  const { MAIL_PROVIDER: provider } = mailProviderEnvironment.parse(value);
  const { APP_ORIGIN: appOrigin } = mailLinkEnvironment.parse(value);
  if (provider === 'resend') {
    const env = resendEnvironment.parse(value);
    return {
      provider,
      async send(payload, expiresAt, outboxId) {
        const response = await request('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `gather-mail/${outboxId}`,
          },
          body: JSON.stringify({
            from: env.RESEND_FROM,
            to: [payload.recipient],
            ...mailContent(payload, expiresAt, appOrigin),
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new Error('mail_provider_rejected');
        }
        resendReceiptSchema.parse(await response.json());
      },
      close: () => {},
    };
  }
  const env = smtpEnvironment.parse(value);
  const transport = createSmtpTransport(env);
  return {
    provider,
    async send(payload, expiresAt, outboxId) {
      await transport.sendMail({
        from: env.SMTP_FROM,
        to: payload.recipient,
        messageId: `<gather.${outboxId}@${env.SMTP_FROM.split('@').at(-1)}>`,
        ...mailContent(payload, expiresAt, appOrigin),
      });
    },
    close: () => transport.close(),
  };
}
