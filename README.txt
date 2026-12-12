سَنَد - نسخة Web محدثة

هيكل الملفات:
index.html
css/styles.css
js/app.js
js/firebase.js
js/ai.js
firestore.rules
server/server.js
server/package.json
server/set-admin.js
server/.env.example
server/.gitignore

قبل التشغيل:
1) حافظ على ملف server/.env الحالي لديك ولا تستبدله. تأكد من وجود GROQ_API_KEY وFIREBASE_SERVICE_ACCOUNT_PATH وبيانات النماذج. انسخ .env.example إلى .env فقط إذا لم يكن لديك ملف .env.
2) ضع service-account.json الذي نزلته من Firebase داخل مجلد server. لا ترسله لأحد ولا ترفعه إلى GitHub.
3) من Terminal داخل مجلد server نفذ: npm install
4) شغّل الخادم: npm start
5) افتح index.html باستخدام Live Server على المنفذ 5500.
6) من Firebase Console > Firestore > Rules انشر محتوى firestore.rules الموجود في جذر المشروع.
7) من Firebase Authentication فعّل Email/Password.

إنشاء مدير النظام:
1) أنشئ مستخدماً بالبريد المطلوب من Firebase Authentication أو من شاشة إنشاء الحساب.
2) من Terminal داخل مجلد server نفذ:
   npm run set-admin -- admin@example.com
3) سجّل خروج المدير ثم ادخل من تبويب «مدير النظام».
لا يوجد مدير تجريبي ولا يمكن للعميل ترقية نفسه.

الجوال:
إذا فتحت الموقع من جوال على نفس شبكة الكمبيوتر، يجب أن يكون الخادم متاحاً من عنوان IP الكمبيوتر، والمنفذ 3000 مفتوحاً في جدار الحماية.
يحدد js/firebase.js عنوان API تلقائياً حسب عنوان الموقع، ويمكن تغييره عبر window.SANAD_API_BASE_URL.
أضف أصل Live Server الخاص بك إلى FRONTEND_ORIGINS في server/.env.

حدود حالية يجب معرفتها:
- PDF النصي مدعوم. PDF الممسوح ضوئياً يحتاج OCR؛ حالياً تظهر رسالة تطلب تحويله إلى صور أو لصق النص.
- صور PNG/JPG/WEBP ترسل إلى نموذج الرؤية المحدد في GROQ_VISION_MODEL. قد تحتاج تغيير اسم النموذج حسب النماذج المتاحة في حساب Groq.
- ترجمة الواجهة الكاملة إلى الإنجليزية لم تُنفذ بعد.
- مكتبة القوانين الرسمية وروابط المصادر لكل دولة لم تُربط بعد؛ لا تعرض هذه النسخة باعتبارها قاعدة تشريعات موثقة أو بديلاً عن المحامي.
- يجب اختبار إعدادات Firebase وGroq والنشر على بيئة فعلية قبل اعتبار المشروع جاهزاً للمستخدمين.