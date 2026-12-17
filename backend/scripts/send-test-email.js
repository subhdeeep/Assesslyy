import 'dotenv/config';
import { sendMail } from '../src/services/email.service.js';

const to = String(process.env.SMTP_TEST_TO || '').trim();
if (!to) {
  console.error('Set SMTP_TEST_TO to a real mailbox before running this test.');
  process.exitCode = 1;
} else {
  try {
    const result = await sendMail({
      to,
      subject: 'Assessly SMTP test email',
      text: 'This is a direct SMTP delivery test from Assessly. If you received this email, Gmail SMTP delivery is working.',
      html: '<p>This is a direct SMTP delivery test from <strong>Assessly</strong>.</p><p>If you received this email, Gmail SMTP delivery is working.</p>'
    });
    console.log(`SMTP test email accepted by the mail server for: ${to}`);
    console.log(`Message ID: ${result?.messageId || 'not returned'}`);
  } catch (error) {
    console.error('SMTP test email failed.');
    console.error('Message:', error?.message || error);
    console.error('Cause:', error?.cause?.message || '');
    console.error('Cause code:', error?.cause?.code || '');
    console.error('Cause response:', error?.cause?.response || '');
    process.exitCode = 1;
  }
}
