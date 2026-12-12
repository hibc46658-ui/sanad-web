import 'dotenv/config';
import { createRequire } from 'node:module';
import admin from 'firebase-admin';

const require = createRequire(import.meta.url);
const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './service-account.json';
const serviceAccount = require(serviceAccountPath);

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const email = (process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('الاستخدام: npm run set-admin -- admin@example.com');
  process.exit(1);
}

async function run() {
  const user = await admin.auth().getUserByEmail(email);
  await admin.auth().setCustomUserClaims(user.uid, { admin: true });
  await admin.firestore().collection('users').doc(user.uid).set({
    uid: user.uid,
    email: user.email || email,
    name: user.displayName || email.split('@')[0],
    role: 'admin',
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });

  console.log(`تم منح صلاحية مدير النظام (admin: true) للحساب: ${email} (${user.uid})`);
  process.exit(0);
}

run().catch(err => {
  console.error('فشل تعيين صلاحية المدير:', err.message);
  process.exit(1);
});