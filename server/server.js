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
  process.env.GROQ_MODEL || process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-120b'
).trim();
const GROQ_VISION_MODEL = String(
  process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct'
).trim();
const GROQ_MAX_TOKENS = Math.min(Math.max(Number(process.env.GROQ_MAX_TOKENS || 700), 250), 1500);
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
      if (allowedOrigins.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(origin) || origin.endsWith('.github.io')) {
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
    'السعودية': 'الأنظمة المعمول بها في المملكة العربية السعودية (نظام العمل السعودي، تنظيم الإيجار/منصة إيجار، نظام الشركات، ونظام المعاملات المدنية).',
    'البحرين': 'القوانين والأنظمة المعمول بها في مملكة البحرين (قانون العمل في القطاع الأهلي، قانون الإيجار، وقانون الشركات التجارية).',
    'الإمارات': 'التشريعات الاتحادية والمحلية في دولة الإمارات العربية المتحدة (قانون تنظيم علاقات العمل، قوانين الإيجار حسب الإمارة، وقانون الشركات التجارية).',
    'الكويت': 'القوانين والأنظمة المعمول بها في دولة الكويت (قانون العمل في القطاع الأهلي، قانون إيجار العقارات، وقانون الشركات).',
    'عُمان': 'القوانين والمراسيم السلطانية في سلطنة عُمان (قانون العمل العُماني، قانون الإيجار، وقانون الشركات التجارية).',
    'قطر': 'القوانين والأنظمة المعمول بها في دولة قطر (قانون العمل القطري، قانون إيجار العقارات، وقانون الشركات التجارية).'
  };
  const countryLine = baseByCountry[c] || `الأنظمة والتشريعات المعمول بها في ${c || 'الدولة المختارة'}.`;
  return `${countryLine} ركّز على تطبيق أحكام ${t || 'العقد'} وفق ممارسات وتنظيمات ${c || 'الدولة المحددة'}.`;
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
  } catch (err) {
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

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GROQ_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error?.message || `Groq API error (${response.status})`);
  }
  return data.choices?.[0]?.message?.content || '';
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

function normalizeReport(parsed, fallbackText, fallbackObj = {}) {
  if (parsed && typeof parsed === 'object') {
    return {
      riskPercent: parsed.riskPercent ?? parsed.risk_percent ?? fallbackObj.riskPercent ?? 50,
      riskLevel: parsed.riskLevel ?? parsed.risk_level ?? fallbackObj.riskLevel ?? 'متوسط',
      suitabilityPercent:
        parsed.suitabilityPercent ?? parsed.suitability_percent ?? fallbackObj.suitabilityPercent ?? 70,
      summary: parsed.summary || fallbackText || fallbackObj.summary || 'ملخص استرشادي للعقد.',
      obligations: parsed.obligations || fallbackObj.obligations || 'راجع الالتزامات في الملخص.',
      dates: parsed.dates || fallbackObj.dates || 'غير محدد في الرد المهيكل.',
      risks: parsed.risks || fallbackObj.risks || 'يُنصح بمراجعة البنود الحساسة مع مختص.',
      questions: Array.isArray(parsed.questions) ? parsed.questions : fallbackObj.questions || []
    };
  }

  return {
    riskPercent: fallbackObj.riskPercent ?? 50,
    riskLevel: fallbackObj.riskLevel ?? 'متوسط',
    suitabilityPercent: fallbackObj.suitabilityPercent ?? 70,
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

    const systemPrompt = `أنت مساعد تحليل عقود قانوني باللغة العربية لنظام "سَنَد".
المرجع النظامي: ${legalContext}
أجب بصيغة JSON صالحة فقط بدون أي نص خارج JSON بالمفاتيح التالية:
{
  "riskPercent": رقم من 0 إلى 100,
  "riskLevel": "منخفض" أو "متوسط" أو "مرتفع",
  "suitabilityPercent": رقم من 0 إلى 100 يمثل وضوح واكتمال بنود العقد,
  "summary": "ملخص واضح ومختصر للعقد وأطرافه وموضوعه",
  "obligations": "أبرز الحقوق والالتزامات لكل طرف وفق نظام ${country}",
  "dates": "المدد والتواريخ والإشعارات والالتزامات الزمنية المذكورة أو غير المذكورة",
  "risks": "البنود الحساسة أو الثغرات أو المخاطر التي تستحق الانتباه مع مراعاة أنظمة ${country}",
  "questions": ["سؤال مقترح 1", "سؤال مقترح 2", "سؤال مقترح 3"]
}
لا تقدم فتوى أو استشارة قانونية ملزمة، واجعل التنبيه واضحاً بأن المراجعة استرشادية.`;

    const userContent = imageDataUrl
      ? [
          {
            type: 'text',
            text: `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}\n${
              contractText ? `ملاحظات أو نص إضافي:\n${contractText.slice(0, 8000)}` : 'استخرج وحلل محتوى العقد الظاهر في الصورة.'
            }`
          },
          {
            type: 'image_url',
            image_url: { url: imageDataUrl }
          }
        ]
      : `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}\n\nنص العقد:\n${contractText.slice(0, 10000)}`;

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
    } catch {
      rawReply = await callGroq({
        model: chosenModel,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        messages: [
          {
            role: 'system',
            content: `أنت مساعد تحليل عقود قانوني باللغة العربية لنظام "سَنَد". ${legalContext} قدّم تحليلاً مختصراً وواضحاً يشمل الملخص، الحقوق والالتزامات، التواريخ، والمخاطر حسب أنظمة ${country}. التنبيه: مراجعة استرشادية أولية وليست استشارة قانونية ملزمة.`
          },
          { role: 'user', content: userContent }
        ]
      });
    }

    const parsed = safeJsonParse(rawReply);
    return res.json({ report: normalizeReport(parsed, rawReply) });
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
    const systemPrompt = `أنت مساعد تحليل عقود قانوني باللغة العربية لنظام "سَنَد".
المرجع النظامي: ${legalContext}
أعد تقييم العقد بناءً على إجابات العميل (صح / خطأ) مع مراعاة أنظمة ${country || 'الدولة المختارة'}.
أرجع JSON فقط بدون أي علامات markdown أو نص إضافي بالبنية التالية:
{"riskPercent":50,"riskLevel":"متوسط","suitabilityPercent":75,"summary":"...","obligations":"...","dates":"...","risks":"...","questions":["..."]}`;

    const userPrompt = `العقد: ${name} | الدولة: ${country} | النوع: ${type}
المخاطر السابقة: ${previousReport.riskLevel || 'غير محدد'} (${previousReport.riskPercent ?? 'غير محدد'}%)
البنود السابقة: ${String(previousReport.risks || '').slice(0, 600)}
إجابات العميل:
${answers.map((a, i) => `${i + 1}. ${String(a.question || '').slice(0, 200)} => ${a.answer ? 'صح' : 'خطأ'}`).join('\n')}`;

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
    } catch {
      rawReply = await callGroq({
        model: GROQ_MODEL,
        temperature: 0.2,
        maxTokens: GROQ_MAX_TOKENS,
        messages: [
          {
            role: 'system',
            content: `أنت مساعد تحليل عقود قانوني باللغة العربية لنظام "سَنَد". ${legalContext} لخّص تحديث تقييم العقد بناءً على إجابات العميل حسب أنظمة ${country || 'الدولة المختارة'}.`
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
    const question = (req.body.question || '').trim();

    if (!question) {
      return res.status(400).json({ error: 'السؤال مطلوب.' });
    }

    const legalContext = getCountryLegalContext(country, topic);
    const systemPrompt = `أنت "مستشار سند"، مساعد قانوني معلوماتي باللغة العربية يركز على الأنظمة الخليجية (${country || 'الخليج'}).
المرجع النظامي: ${legalContext}
السياق:
- الدولة: ${country || 'غير محددة'}
- نوع الموضوع: ${topic || 'غير محدد'}
- صفة السائل: ${role || 'غير محددة'}

قدم إجابة منظمة ومباشرة وواضحة توضح:
1. الفكرة النظامية العامة والمبادئ ذات الصلة في ${country || 'الدولة المختارة'}.
2. الخطوات أو المستندات أو النقاط العملية التي ينبغي الانتباه لها.
3. تنبيهاً موجزاً بأن الإجابة معلوماتية استرشادية وليست بديلاً عن المحامي أو الجهة الرسمية.`;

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