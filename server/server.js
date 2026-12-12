import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PDFParse } from 'pdf-parse';
import admin from 'firebase-admin';

const require = createRequire(import.meta.url);
const app = express();

const PORT = Number(process.env.PORT || 3000);
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || '').trim();
const GROQ_MODEL = String(
  process.env.GROQ_MODEL || process.env.GROQ_TEXT_MODEL || 'llama-3.3-70b-versatile'
).trim();
const GROQ_VISION_MODEL = String(
  process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct'
).trim();
const GROQ_MAX_TOKENS = Math.min(Math.max(Number(process.env.GROQ_MAX_TOKENS || 550), 200), 1200);
const MAX_CONTRACT_TEXT_CHARS = Math.min(
  Math.max(Number(process.env.MAX_CONTRACT_TEXT_CHARS || 3500), 1000),
  8000
);
const SERVICE_ACCOUNT_PATH =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  './service-account.json';

if (!GROQ_API_KEY) {
  console.error('Missing GROQ_API_KEY in server/.env');
  process.exit(1);
}

const serviceAccount = require(SERVICE_ACCOUNT_PATH);
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const allowedOrigins = (
  process.env.FRONTEND_ORIGINS ||
  process.env.FRONTEND_ORIGIN ||
  'http://localhost:5500,http://127.0.0.1:5500,http://localhost:3000'
)
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true);
      if (
        allowedOrigins.includes(origin) ||
        /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(origin) ||
        origin.endsWith('.github.io')
      ) {
        return cb(null, true);
      }
      return cb(new Error('Origin not allowed by CORS'));
    }
  })
);
app.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 }
});

function getCountryLegalContext(country, type) {
  const c = String(country || '').trim();
  const t = String(type || '').trim();
  const baseByCountry = {
    'السعودية': 'الأنظمة المعمول بها في المملكة العربية السعودية (نظام العمل، الإيجار، الشركات، والمعاملات المدنية).',
    'البحرين': 'القوانين والأنظمة في مملكة البحرين (العمل، الإيجار، والشركات التجارية).',
    'الإمارات': 'التشريعات في دولة الإمارات العربية المتحدة (علاقات العمل، الإيجار، والشركات التجارية).',
    'الكويت': 'القوانين والأنظمة في دولة الكويت (العمل، إيجار العقارات، والشركات).',
    'عُمان': 'القوانين والمراسيم في سلطنة عُمان (العمل، الإيجار، والشركات التجارية).',
    'قطر': 'القوانين والأنظمة في دولة قطر (العمل، إيجار العقارات، والشركات التجارية).'
  };
  const countryLine = baseByCountry[c] || `الأنظمة والتشريعات في ${c || 'الدولة المختارة'}.`;
  return `${countryLine} ركّز على ${t || 'العقد'} في ${c || 'الدولة المحددة'}.`;
}

function clipTextWithNotice(rawText, maxChars) {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return { text: '', truncated: false };
  if (cleaned.length <= maxChars) return { text: cleaned, truncated: false };
  return {
    text: `${cleaned.slice(0, maxChars)}\n\n[ملاحظة: تم اقتطاع بقية النص لتقليل استهلاك حد الرموز في الدقيقة]`,
    truncated: true
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractRetrySeconds(message) {
  const match = String(message || '').match(/try again in\s+([\d.]+)s/i);
  if (!match) return 0;
  const sec = Number(match[1]);
  return Number.isFinite(sec) ? Math.min(Math.max(sec, 1), 8) : 0;
}

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'مطلوب رمز الدخول Bearer token.' });
    }
    const decoded = await admin.auth().verifyIdToken(match[1]);
    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: 'رمز الدخول غير صالح أو منتهي الصلاحية.' });
  }
}

async function callGroq({
  model,
  messages,
  temperature = 0.25,
  responseFormat,
  maxTokens = GROQ_MAX_TOKENS
}) {
  const payload = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens
  };
  if (responseFormat) payload.response_format = responseFormat;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      return data.choices?.[0]?.message?.content || '';
    }

    const errMsg = data.error?.message || `Groq API error (${response.status})`;
    const isRateLimit = response.status === 429 || /rate limit|tokens per minute|tpm/i.test(errMsg);
    const retrySec = extractRetrySeconds(errMsg);

    if (isRateLimit && attempt === 0 && retrySec > 0 && retrySec <= 6) {
      await sleep(Math.ceil(retrySec * 1000) + 250);
      continue;
    }

    if (isRateLimit) {
      throw new Error(
        retrySec > 0
          ? `تم الوصول للحد المؤقت لرموز النموذج في الدقيقة. أعد المحاولة بعد ${retrySec} ثوانٍ أو قلّل طول النص.`
          : 'تم الوصول للحد المؤقت لرموز النموذج في الدقيقة. انتظر بضع ثوانٍ ثم أعد المحاولة.'
      );
    }

    throw new Error(errMsg);
  }

  return '';
}

function safeJsonParse(raw) {
  if (!raw) return null;
  const cleaned = String(raw)
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function normalizeScore(val, fallback) {
  const num = Number(String(val ?? '').replace('%', '').trim());
  if (Number.isFinite(num) && num >= 0 && num <= 100) {
    return Math.max(5, Math.min(95, Math.round(num)));
  }
  return fallback;
}

function normalizeLevel(rawLevel, score) {
  const s = String(rawLevel || '').trim();
  if (s === 'مرتفع' || s.toLowerCase() === 'high') return 'مرتفع';
  if (s === 'متوسط' || s.toLowerCase() === 'medium') return 'متوسط';
  if (s === 'منخفض' || s.toLowerCase() === 'low') return 'منخفض';
  if (score >= 65) return 'مرتفع';
  if (score >= 35) return 'متوسط';
  return 'منخفض';
}

function normalizeReport(parsed, fallbackText, fallbackObj = {}) {
  if (parsed && typeof parsed === 'object') {
    const riskScore = normalizeScore(
      parsed.riskPercent ?? parsed.risk_percent,
      normalizeScore(fallbackObj.riskPercent, 45)
    );
    const riskLevel = normalizeLevel(
      parsed.riskLevel ?? parsed.risk_level ?? fallbackObj.riskLevel,
      riskScore
    );
    const suitabilityScore = normalizeScore(
      parsed.suitabilityPercent ?? parsed.suitability_percent,
      normalizeScore(fallbackObj.suitabilityPercent, 75)
    );

    return {
      riskPercent: riskScore,
      riskLevel,
      suitabilityPercent: suitabilityScore,
      summary: parsed.summary || fallbackText || fallbackObj.summary || 'ملخص استرشادي للعقد.',
      obligations: parsed.obligations || fallbackObj.obligations || 'راجع الالتزامات في الملخص.',
      dates: parsed.dates || fallbackObj.dates || 'غير محدد في الرد المهيكل.',
      risks: parsed.risks || fallbackObj.risks || 'يُنصح بمراجعة البنود الحساسة مع مختص.',
      questions: Array.isArray(parsed.questions) ? parsed.questions : fallbackObj.questions || []
    };
  }

  const riskScore = normalizeScore(fallbackObj.riskPercent, 45);
  const riskLevel = normalizeLevel(fallbackObj.riskLevel, riskScore);
  const suitabilityScore = normalizeScore(fallbackObj.suitabilityPercent, 75);

  return {
    riskPercent: riskScore,
    riskLevel,
    suitabilityPercent: suitabilityScore,
    summary: String(fallbackText || '').trim() || 'تعذر استخراج ملخص مهيكل؛ راجع النص مع مختص.',
    obligations: fallbackObj.obligations || 'راجع التفاصيل الواردة في الملخص.',
    dates: fallbackObj.dates || 'غير محدد.',
    risks: fallbackObj.risks || 'مراجعة استرشادية أولية وليست استشارة قانونية ملزمة.',
    questions: fallbackObj.questions || []
  };
}

async function extractTextFromFile(file) {
  const mime = (file.mimetype || '').toLowerCase();
  const ext = (file.originalname.split('.').pop() || '').toLowerCase();

  if (mime.startsWith('text/') || ext === 'txt') {
    return { mode: 'text', text: file.buffer.toString('utf8') };
  }

  if (mime === 'application/pdf' || ext === 'pdf') {
    const parser = new PDFParse({ data: file.buffer });
    try {
      const result = await parser.getText();
      const text = (result.text || '').trim();
      if (text.length < 40) {
        return {
          mode: 'error',
          error:
            'هذا الملف يبدو ممسوحاً ضوئياً (Scanned PDF) ولا يحتوي نصاً قابلاً للنسخ. يُرجى تحويله إلى صور PNG/JPG أو لصق نص العقد.'
        };
      }
      return { mode: 'text', text };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    const base64 = file.buffer.toString('base64');
    const dataUrl = `data:${mime || 'image/jpeg'};base64,${base64}`;
    return { mode: 'image', dataUrl };
  }

  return { mode: 'error', error: 'نوع الملف غير مدعوم.' };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'sanad-api',
    serviceAccountExists: fs.existsSync(SERVICE_ACCOUNT_PATH)
  });
});

app.post('/api/help-requests/:id/reply', requireAuth, async (req, res) => {
  try {
    if (req.user?.admin !== true) {
      return res.status(403).json({ error: 'غير مصرح؛ الصلاحية لمدير النظام فقط.' });
    }

    const id = String(req.params.id || '').trim();
    const replyText = String(req.body?.adminReply || '').trim();
    if (!id || !replyText) {
      return res.status(400).json({ error: 'معرف الرسالة أو نص الرد غير صالح.' });
    }

    await admin
      .firestore()
      .collection('helpRequests')
      .doc(id)
      .set(
        {
          adminReply: replyText,
          status: 'answered',
          repliedAt: admin.firestore.FieldValue.serverTimestamp(),
          notificationSeen: false
        },
        { merge: true }
      );

    return res.json({ ok: true });
  } catch (err) {
    console.error('help-requests reply error:', err);
    return res.status(500).json({ error: err.message || 'فشل حفظ الرد.' });
  }
});

app.post('/api/analyze-contract', requireAuth, upload.single('file'), async (req, res) => {
  try {
    const country = (req.body.country || '').trim();
    const type = (req.body.type || '').trim();
    const rawName = (req.body.name || req.file?.originalname || type || 'عقد').trim();
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      name = rawName;
    }
    let contractText = (req.body.text || '').trim();

    if (!country || !type) {
      return res.status(400).json({ error: 'الدولة ونوع العقد مطلوبان.' });
    }

    let imageDataUrl = null;
    if (req.file) {
      const extracted = await extractTextFromFile(req.file);
      if (extracted.mode === 'error') {
        return res.status(400).json({ error: extracted.error });
      }
      if (extracted.mode === 'text') {
        contractText = [contractText, extracted.text].filter(Boolean).join('\n\n---\n\n');
      } else if (extracted.mode === 'image') {
        imageDataUrl = extracted.dataUrl;
      }
    }

    if (!contractText && !imageDataUrl) {
      return res.status(400).json({ error: 'يرجى إدخال نص العقد أو إرفاق ملف صالح.' });
    }

    const legalContext = getCountryLegalContext(country, type);
    const clippedText = clipTextWithNotice(
      contractText,
      imageDataUrl ? 2200 : MAX_CONTRACT_TEXT_CHARS
    );

    const systemPrompt = `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد".
المرجع: ${legalContext}
أجب بـ JSON فقط بالمفاتيح التالية بدون نص خارجي:
{"riskPercent":45,"riskLevel":"متوسط","suitabilityPercent":75,"summary":"...","obligations":"...","dates":"...","risks":"...","questions":["سؤال 1","سؤال 2","سؤال 3"]}
اجعل النقاط موجزة ودقيقة ووضّح أن التحليل استرشادي أولي وليس استشارة ملزمة.`;

    const userContent = imageDataUrl
      ? [
          {
            type: 'text',
            text: `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}\n${
              clippedText.text ? `ملاحظات أو نص إضافي:\n${clippedText.text}` : 'حلل محتوى العقد الظاهر في الصورة.'
            }`
          },
          {
            type: 'image_url',
            image_url: { url: imageDataUrl }
          }
        ]
      : `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}\n\nنص العقد:\n${clippedText.text}`;

    const chosenModel = imageDataUrl ? GROQ_VISION_MODEL : GROQ_MODEL;

    let rawReply = '';
    try {
      rawReply = await callGroq({
        model: chosenModel,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        responseFormat: imageDataUrl ? undefined : { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
        ]
      });
    } catch (primaryErr) {
      if (/حد الرموز في الدقيقة|rate limit/i.test(primaryErr.message)) {
        throw primaryErr;
      }
      rawReply = await callGroq({
        model: chosenModel,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        messages: [
          {
            role: 'system',
            content: `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد". ${legalContext} قدّم ملخصاً موجزاً للحقوق والالتزامات والتواريخ والمخاطر (مراجعة استرشادية أولية).`
          },
          { role: 'user', content: userContent }
        ]
      });
    }

    const parsed = safeJsonParse(rawReply);
    const report = normalizeReport(parsed, rawReply);
    if (clippedText.truncated) {
      report.risks = `${report.risks}\n\n• تم تحليل الجزء الأول من النص (${MAX_CONTRACT_TEXT_CHARS} حرف) للحفاظ على حد الرموز في الدقيقة.`.trim();
    }

    return res.json({ report });
  } catch (err) {
    console.error('analyze-contract error:', err);
    return res.status(500).json({ error: err.message || 'حدث خطأ أثناء تحليل العقد.' });
  }
});

app.post('/api/reanalyze-contract', requireAuth, async (req, res) => {
  try {
    const country = (req.body.country || '').trim();
    const type = (req.body.type || '').trim();
    const name = (req.body.name || 'عقد').trim();
    const previousReport = req.body.previousReport || {};
    const answers = Array.isArray(req.body.answers) ? req.body.answers : [];

    if (!answers.length) {
      return res.status(400).json({ error: 'إجابات الأسئلة مطلوبة لتحديث التحليل.' });
    }

    const legalContext = getCountryLegalContext(country, type);
    const systemPrompt = `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد".
المرجع: ${legalContext}
أعد تقييم العقد بناءً على إجابات العميل (صح / خطأ) وأرجع JSON فقط:
{"riskPercent":45,"riskLevel":"متوسط","suitabilityPercent":75,"summary":"...","obligations":"...","dates":"...","risks":"...","questions":["..."]}`;

    const userPrompt = `العقد: ${name} | الدولة: ${country} | النوع: ${type}
المخاطر السابقة: ${previousReport.riskLevel || 'غير محدد'} (${previousReport.riskPercent ?? 'غير محدد'}%)
البنود السابقة: ${String(previousReport.risks || '').slice(0, 450)}
إجابات العميل:
${answers.map((a, i) => `${i + 1}. ${String(a.question || '').slice(0, 160)} => ${a.answer ? 'صح' : 'خطأ'}`).join('\n')}`;

    let rawReply = '';
    try {
      rawReply = await callGroq({
        model: GROQ_MODEL,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        responseFormat: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      });
    } catch (primaryErr) {
      if (/حد الرموز في الدقيقة|rate limit/i.test(primaryErr.message)) {
        throw primaryErr;
      }
      rawReply = await callGroq({
        model: GROQ_MODEL,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        messages: [
          {
            role: 'system',
            content: `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد". ${legalContext} لخّص تحديث التقييم بناءً على إجابات العميل.`
          },
          { role: 'user', content: userPrompt }
        ]
      });
    }

    const parsed = safeJsonParse(rawReply);
    const notes = answers.map(a => `${a.answer ? '✓ صح' : '✗ خطأ'}: ${a.question}`).join('\n');
    const fallbackReport = {
      ...previousReport,
      risks: `${previousReport.risks || ''}\n\nتحديث بناءً على إجاباتك:\n${notes}`.trim()
    };

    return res.json({ report: normalizeReport(parsed, rawReply, fallbackReport) });
  } catch (err) {
    console.error('reanalyze-contract error:', err);
    return res.status(500).json({ error: err.message || 'حدث خطأ أثناء تحديث التحليل.' });
  }
});

app.post('/api/advisor', requireAuth, async (req, res) => {
  try {
    const country = (req.body.country || '').trim();
    const topic = (req.body.topic || '').trim();
    const role = (req.body.role || '').trim();
    const question = String(req.body.question || '').trim().slice(0, 2000);

    if (!question) {
      return res.status(400).json({ error: 'السؤال مطلوب.' });
    }

    const legalContext = getCountryLegalContext(country, topic);
    const systemPrompt = `أنت "مستشار سند"، مساعد قانوني معلوماتي مختصر باللغة العربية لـ (${country || 'الخليج'}).
المرجع: ${legalContext}
السياق: الدولة=${country || 'غير محددة'} | الموضوع=${topic || 'غير محدد'} | الصفة=${role || 'غير محددة'}.
اذكر بإيجاز: 1) المبدأ النظامي العام 2) الخطوات أو النقاط العملية 3) تنبيه بأنها معلومة استرشادية وليست بديلاً عن المحامي.`;

    const answer = await callGroq({
      model: GROQ_MODEL,
      temperature: 0.3,
      maxTokens: GROQ_MAX_TOKENS,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: question }
      ]
    });

    return res.json({ answer });
  } catch (err) {
    console.error('advisor error:', err);
    return res.status(500).json({ error: err.message || 'حدث خطأ أثناء التواصل مع المستشار.' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Sanad server running on http://localhost:${PORT}`);
});