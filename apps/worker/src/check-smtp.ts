import { verifySmtpConnection } from './providers/mail.js';

try {
  await verifySmtpConnection(process.env);
  console.info('SMTP connection verified.');
} catch {
  console.error('SMTP check failed. Review the provider, host, port, TLS, sender and credentials.');
  process.exitCode = 1;
}
