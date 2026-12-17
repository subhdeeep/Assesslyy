import 'dotenv/config';
import { getEmailStatus, verifyEmailTransport } from '../src/services/email.service.js';

console.log('Testing Assessly SMTP connectivity...');
console.log(JSON.stringify(getEmailStatus(), null, 2));

const ok = await verifyEmailTransport({ silent: false });
if (ok) {
  console.log('SMTP connectivity OK.');
  process.exitCode = 0;
} else {
  console.error('SMTP connectivity failed or SMTP is not configured.');
  process.exitCode = 1;
}
