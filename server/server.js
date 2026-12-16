import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import admin from 'firebase-admin';

const require = createRequire(import.meta.url);
const app = express();

const PORT = Number(process.env.PORT || 3000);
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || '').trim();
const GROQ_MODEL = String(
  process.env.GROQ_MODEL || process.env.GROQ_TEXT_MODEL || 'llama-3.3-70b-versatile'
).trim();
const GROQ_VISION_MODEL = String(process.env.GROQ_VISION_MODEL || '').trim();
const GROQ_MAX_TOKENS = Math.min(Math.max(Number(process.env.GROQ_MAX_TOKENS || 1200), 400), 2200);
const CHUNK_SIZE_CHARS = Math.min(
  Math.max(Number(process.env.CHUNK_SIZE_CHARS || 2400), 900),
  4500
);
const MAX_TOTAL_CONTRACT_CHARS = Math.min(
  Math.max(Number(process.env.MAX_TOTAL_CONTRACT_CHARS || 30000), 3000),
  60000
);
const MAX_CHUNKS_PER_REQUEST = Math.min(
  Math.max(Number(process.env.MAX_CHUNKS_PER_REQUEST || 8), 2),
  15
);
const SERVICE_ACCOUNT_PATH =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  './service-account.json';

if (!GROQ_API_KEY) {
  console.error('Missing GROQ_API_KEY in server/.env');
  process.exit(1);
}

if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
  console.error(`Missing Firebase service account file at: ${SERVICE_ACCOUNT_PATH}`);
  process.exit(1);
}

const serviceAccount = require(SERVICE_ACCOUNT_PATH);
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

let pdfParseModule = null;
try {
  pdfParseModule = require('pdf-parse');
} catch (err) {
  console.warn('pdf-parse load warning:', err?.message || err);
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
        origin.endsWith('.github.io') ||
        /\.(ngrok-free\.app|ngrok\.io|trycloudflare\.com|loca\.lt|onrender\.com)$/i.test(origin)
      ) {
        return cb(null, true);
      }
      return cb(new Error('Origin not allowed by CORS'));
    }
  })
);
app.use(express.json({ limit: '5mb' }));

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

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractRetrySeconds(message) {
  const match = String(message || '').match(/try again in\s+([\d.]+)s/i);
  if (!match) return 0;
  const sec = Number(match[1]);
  return Number.isFinite(sec) ? Math.min(Math.max(sec, 1), 9) : 0;
}

function splitContractIntoChunks(rawText, chunkSize = CHUNK_SIZE_CHARS, maxChunks = MAX_CHUNKS_PER_REQUEST) {
  const normalized = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) return { chunks: [], truncatedByLimit: false };

  const bounded = normalized.slice(0, MAX_TOTAL_CONTRACT_CHARS);
  const chunks = [];
  let cursor = 0;

  while (cursor < bounded.length && chunks.length < maxChunks) {
    let end = Math.min(cursor + chunkSize, bounded.length);
    if (end < bounded.length) {
      const slice = bounded.slice(cursor, end);
      const lastPara = slice.lastIndexOf('\n\n');
      const lastLine = slice.lastIndexOf('\n');
      const lastSentence = Math.max(slice.lastIndexOf('۔'), slice.lastIndexOf('.'), slice.lastIndexOf('؛'));
      const cutAt = Math.max(lastPara, lastLine, lastSentence);
      if (cutAt > Math.floor(chunkSize * 0.45)) {
        end = cursor + cutAt + 1;
      }
    }
    const part = bounded.slice(cursor, end).trim();
    if (part) chunks.push(part);
    cursor = end;
  }

  const truncatedByLimit = cursor < normalized.length;
  return { chunks, truncatedByLimit };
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
  temperature = 0.05,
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

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 35000);

    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        return data.choices?.[0]?.message?.content || '';
      }

      const errMsg = data.error?.message || `Groq API error (${response.status})`;
      const isJsonGenFail = /failed to generate json/i.test(errMsg);
      if (isJsonGenFail && payload.response_format) {
        delete payload.response_format;
        continue;
      }

      const isRateLimit = response.status === 429 || /rate limit|tokens per minute|tpm/i.test(errMsg);
      const retrySec = extractRetrySeconds(errMsg) || (attempt === 0 ? 3 : 6);

      if (isRateLimit && attempt < 2) {
        await sleep(Math.min(Math.ceil(retrySec * 1000) + 500, 9500));
        continue;
      }

      if (isRateLimit) {
        throw new Error(
          'الحد المؤقت لرموز النموذج ممتلئ حالياً بسبب كثرة الطلبات خلال دقيقة. انتظر بضع ثوانٍ ثم أعد المحاولة.'
        );
      }

      throw new Error(errMsg);
    } catch (err) {
      clearTimeout(timeoutId);
      if (err?.name === 'AbortError') {
        if (attempt < 2) {
          await sleep(1500);
          continue;
        }
        throw new Error('استغرق الخادم وقتاً أطول من المعتاد في الاستجابة. يرجى المحاولة مرة أخرى.');
      }
      throw err;
    }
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

function stringifyField(val, fallback = '') {
  if (val === null || val === undefined) return fallback;
  if (Array.isArray(val)) {
    const items = val
      .map(x => (typeof x === 'object' ? JSON.stringify(x) : String(x)))
      .map(s => s.trim())
      .filter(Boolean);
    return items.join('\n• ');
  }
  if (typeof val === 'object') {
    return Object.entries(val)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join('\n')
      .trim();
  }
  return String(val).trim();
}

function normalizeLevel(rawLevel, fallbackScore = 45) {
  const s = String(rawLevel || '').trim();
  if (s.includes('مرتفع') || s.toLowerCase().includes('high')) return 'مرتفع';
  if (s.includes('متوسط') || s.toLowerCase().includes('medium')) return 'متوسط';
  if (s.includes('منخفض') || s.toLowerCase().includes('low')) return 'منخفض';
  if (fallbackScore >= 65) return 'مرتفع';
  if (fallbackScore >= 35) return 'متوسط';
  return 'منخفض';
}

function countPatternMatches(text, regex) {
  if (!text) return 0;
  const globalRegex = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  const matches = text.match(globalRegex);
  return matches ? matches.length : 0;
}

function computeDeterministicRisk(parsed, fallbackObj = {}, sourceText = '') {
  const rawLevel = parsed?.riskLevel ?? parsed?.risk_level ?? fallbackObj?.riskLevel;
  const rawScore = Number(String(parsed?.riskPercent ?? parsed?.risk_percent ?? '').replace('%', '').trim());
  const hasModelScore = Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 100;

  const baseLevel = normalizeLevel(rawLevel, hasModelScore ? rawScore : 45);

  const summary = stringifyField(parsed?.summary ?? fallbackObj?.summary, '');
  const obligations = stringifyField(parsed?.obligations ?? fallbackObj?.obligations, '');
  const dates = stringifyField(parsed?.dates ?? fallbackObj?.dates, '');
  const risksText = stringifyField(parsed?.risks ?? fallbackObj?.risks, '');
  const questions = Array.isArray(parsed?.questions)
    ? parsed.questions
    : (Array.isArray(fallbackObj?.questions) ? fallbackObj.questions : []);

  const combinedCorpus = `${sourceText || ''}\n${risksText}\n${summary}`.slice(0, 12000);

  const severeClauseRegex = /(جزائي|غرامة|تعويض|فسخ|إنهاء تعسفي|تنازل|غير محدد|مبهم|مخالفة نظام|مسؤولية غير محدودة|شرط مجحف|عدم منافسة|إخلاء مسؤولية|تأخير|إخلال|نزاع|قضائي|تحكيم)/i;
  const severeHits = Math.min(countPatternMatches(combinedCorpus, severeClauseRegex), 8);

  const missingClausesRegex = /(غير محدد|غير مذكور|مفقود|ناقص|لا يوجد|غامض|بدون تحديد|يُتفق عليه لاحق)/i;
  const missingHits = Math.min(countPatternMatches(`${risksText}\n${dates}\n${obligations}`, missingClausesRegex), 6);

  let riskScore;
  if (hasModelScore) {
    riskScore = Math.round(rawScore * 0.65 + (14 + severeHits * 5 + missingHits * 4) * 0.35);
  } else {
    const levelAnchor = baseLevel === 'مرتفع' ? 72 : baseLevel === 'متوسط' ? 46 : 20;
    riskScore = levelAnchor + (severeHits - 2) * 3 + (missingHits - 1) * 2;
  }

  if (Array.isArray(fallbackObj?.answers) && fallbackObj.answers.length) {
    const falseAnswers = fallbackObj.answers.filter(a => a && a.answer === false).length;
    const trueAnswers = fallbackObj.answers.filter(a => a && a.answer === true).length;
    riskScore += falseAnswers * 6 - trueAnswers * 4;
  }

  const riskPercent = Math.max(5, Math.min(96, Math.round(riskScore)));
  const finalLevel = riskPercent >= 65 ? 'مرتفع' : riskPercent >= 35 ? 'متوسط' : 'منخفض';

  let completeness = 35;
  if (summary.length > 35) completeness += 15;
  if (obligations.length > 30) completeness += 15;
  if (dates.length > 8 && !/غير محدد|غير مذكور/i.test(dates)) completeness += 12;
  if (risksText.length > 25) completeness += 11;
  if (questions.length >= 2) completeness += 7;
  if (String(sourceText || '').trim().length > 250) completeness += 5;

  const suitabilityPercent = Math.max(30, Math.min(98, completeness));

  return {
    riskPercent,
    riskLevel: finalLevel,
    suitabilityPercent
  };
}

function normalizeReport(parsed, fallbackText, fallbackObj = {}, sourceText = '') {
  const computed = computeDeterministicRisk(parsed || {}, fallbackObj || {}, sourceText);
  const cleanTextFallback = String(fallbackText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  if (parsed && typeof parsed === 'object') {
    return {
      riskPercent: computed.riskPercent,
      riskLevel: computed.riskLevel,
      suitabilityPercent: computed.suitabilityPercent,
      summary: stringifyField(parsed.summary) || cleanTextFallback || stringifyField(fallbackObj.summary) || 'ملخص استرشادي للعقد.',
      obligations: stringifyField(parsed.obligations) || stringifyField(fallbackObj.obligations) || 'راجع الالتزامات في الملخص.',
      dates: stringifyField(parsed.dates) || stringifyField(fallbackObj.dates) || 'غير محدد في العقد.',
      risks: stringifyField(parsed.risks) || stringifyField(fallbackObj.risks) || 'يُنصح بمراجعة البنود الحساسة مع مختص.',
      questions: Array.isArray(parsed.questions)
        ? parsed.questions.map(q => stringifyField(q)).filter(Boolean)
        : (Array.isArray(fallbackObj.questions) ? fallbackObj.questions : [])
    };
  }

  return {
    riskPercent: computed.riskPercent,
    riskLevel: computed.riskLevel,
    suitabilityPercent: computed.suitabilityPercent,
    summary: cleanTextFallback || stringifyField(fallbackObj.summary) || 'ملخص استرشادي أولي للعقد.',
    obligations: stringifyField(fallbackObj.obligations) || 'راجع الالتزامات والحقوق الواردة في ملخص العقد.',
    dates: stringifyField(fallbackObj.dates) || 'غير محدد بوضوح في العقد.',
    risks: stringifyField(fallbackObj.risks) || 'مراجعة استرشادية أولية وليست استشارة قانونية ملزمة.',
    questions: Array.isArray(fallbackObj.questions) && fallbackObj.questions.length
      ? fallbackObj.questions
      : ['هل تم تحديد مدد الإشعار والإنهاء بوضوح؟', 'هل تتوافق شروط التعويض والجزاءات مع الأنظمة المعمول بها؟']
  };
}

function mergeChunkReports(chunkReports, fullSourceText, country, type, name) {
  const levelRank = { 'منخفض': 1, 'متوسط': 2, 'مرتفع': 3 };
  let highestLevel = 'منخفض';

  const summaries = [];
  const obligations = [];
  const dates = [];
  const risks = [];
  const questionsSet = new Set();
  const scores = [];

  chunkReports.forEach((rep, idx) => {
    const lvl = normalizeLevel(rep.riskLevel, rep.riskPercent);
    if ((levelRank[lvl] || 1) > (levelRank[highestLevel] || 1)) {
      highestLevel = lvl;
    }
    if (typeof rep.riskPercent === 'number' && Number.isFinite(rep.riskPercent)) {
      scores.push(rep.riskPercent);
    }

    const prefix = chunkReports.length > 1 ? `[جزء ${idx + 1}] ` : '';
    if (rep.summary && rep.summary !== 'ملخص استرشادي للعقد.') {
      summaries.push(`${prefix}${rep.summary}`.slice(0, 500));
    }
    if (rep.obligations && rep.obligations !== 'راجع الالتزامات في الملخص.') {
      obligations.push(`${prefix}${rep.obligations}`.slice(0, 500));
    }
    if (rep.dates && rep.dates !== 'غير محدد في العقد.') {
      dates.push(`${prefix}${rep.dates}`.slice(0, 350));
    }
    if (rep.risks && rep.risks !== 'يُنصح بمراجعة البنود الحساسة مع مختص.') {
      risks.push(`${prefix}${rep.risks}`.slice(0, 500));
    }
    if (Array.isArray(rep.questions)) {
      rep.questions.forEach(q => {
        if (q && questionsSet.size < 4) questionsSet.add(String(q).trim());
      });
    }
  });

  const avgScore = scores.length
    ? Math.round(scores.reduce((acc, n) => acc + n, 0) / scores.length)
    : undefined;

  const combinedObj = {
    riskLevel: highestLevel,
    ...(typeof avgScore === 'number' ? { riskPercent: avgScore } : {}),
    summary: summaries.join('\n') || `ملخص تحليل العقد "${name}" (${type} - ${country}).`,
    obligations: obligations.join('\n') || 'راجع الالتزامات والبنود التشغيلية في العقد.',
    dates: dates.join('\n') || 'غير محدد بوضوح في النص.',
    risks: risks.join('\n') || 'مراجعة استرشادية أولية؛ يُنصح بالتدقيق القانوني قبل التوقيع.',
    questions: Array.from(questionsSet)
  };

  return normalizeReport(combinedObj, combinedObj.summary, combinedObj, fullSourceText);
}

async function analyzeSingleChunk({ chunkText, country, type, name, partIndex, totalParts }) {
  const legalContext = getCountryLegalContext(country, type);
  const partLabel = totalParts > 1 ? ` (الجزء ${partIndex} من ${totalParts})` : '';
  const systemPrompt = `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد".
المرجع: ${legalContext}
أرجع كائن JSON صالحاً فقط بالمفاتيح التالية:
{"riskPercent":48,"riskLevel":"متوسط","summary":"...","obligations":"...","dates":"...","risks":"...","questions":["سؤال 1","سؤال 2"]}
احسب riskPercent بدقة من 5 إلى 95 بناءً على خطورة البنود والغموض والنواقص الفعلية في هذا النص دون تثبيت رقم واحد، واجعل riskLevel إحدى القيم: "منخفض" أو "متوسط" أو "مرتفع".`;

  const userPrompt = `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}${partLabel}\n\nنص العقد:\n${chunkText}`;

  const rawReply = await callGroq({
    model: GROQ_MODEL,
    temperature: 0.05,
    maxTokens: GROQ_MAX_TOKENS,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  });

  const parsed = safeJsonParse(rawReply);
  return normalizeReport(parsed, rawReply, {}, chunkText);
}

async function parsePdfBuffer(buffer) {
  if (!pdfParseModule) {
    throw new Error('حزمة قراءة ملفات PDF غير مثبتة على الخادم.');
  }
  if (typeof pdfParseModule.PDFParse === 'function') {
    const parser = new pdfParseModule.PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return String(result?.text || '').trim();
    } finally {
      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => {});
      }
    }
  }
  if (typeof pdfParseModule === 'function') {
    const data = await pdfParseModule(buffer);
    return String(data?.text || '').trim();
  }
  throw new Error('صيغة حزمة pdf-parse غير مدعومة.');
}

async function extractTextFromFile(file) {
  const mime = (file.mimetype || '').toLowerCase();
  const ext = (file.originalname.split('.').pop() || '').toLowerCase();

  if (mime.startsWith('text/') || ext === 'txt') {
    return { mode: 'text', text: file.buffer.toString('utf8') };
  }

  if (mime === 'application/pdf' || ext === 'pdf') {
    let text = '';
    try {
      text = await parsePdfBuffer(file.buffer);
    } catch (err) {
      console.warn('PDF parse warning:', err?.message || err);
    }
    if (text.length < 25) {
      return {
        mode: 'fallback_pdf_note',
        text: `ملف عقد مرفق باسم (${file.originalname}) بصيغة PDF. قد يكون الملف ممسوحاً ضوئياً أو ذا نص محدود؛ قم بتقديم تحليل استرشادي عام ومنهجي لهذا النوع من العقود بناءً على البيانات المتاحة.`
      };
    }
    return { mode: 'text', text };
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
      if (extracted.mode === 'text' || extracted.mode === 'fallback_pdf_note') {
        contractText = [contractText, extracted.text].filter(Boolean).join('\n\n---\n\n');
      } else if (extracted.mode === 'image') {
        imageDataUrl = extracted.dataUrl;
      }
    }

    if (!contractText && !imageDataUrl) {
      return res.status(400).json({ error: 'يرجى إدخال نص العقد أو إرفاق ملف صالح.' });
    }

    if (imageDataUrl && !contractText) {
      const legalContext = getCountryLegalContext(country, type);
      if (GROQ_VISION_MODEL) {
        try {
          const rawReply = await callGroq({
            model: GROQ_VISION_MODEL,
            temperature: 0.05,
            maxTokens: GROQ_MAX_TOKENS,
            messages: [
              {
                role: 'system',
                content: `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد". ${legalContext} قدّم ملخصاً موجزاً للحقوق والالتزامات والتواريخ والمخاطر وسؤالين مقترحين.`
              },
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `الدولة: ${country}\nنوع العقد: ${type}\nاسم العقد: ${name}\nحلل محتوى العقد الظاهر في الصورة.`
                  },
                  {
                    type: 'image_url',
                    image_url: { url: imageDataUrl }
                  }
                ]
              }
            ]
          });
          return res.json({ report: normalizeReport(null, rawReply, {}, name) });
        } catch (visionErr) {
          console.warn('Vision model fallback to text guidance:', visionErr?.message || visionErr);
        }
      }

      const fallbackGuidance = await callGroq({
        model: GROQ_MODEL,
        temperature: 0.05,
        maxTokens: GROQ_MAX_TOKENS,
        messages: [
          {
            role: 'system',
            content: `أنت مساعد تحليل عقود استرشادي لنظام "سَنَد". ${legalContext} قدم تحليلاً استرشادياً منظماً لـ (${type}) في (${country}) مع توضيح أن الصورة المرفقة (${name}) تحتاج نصها أو نسخة PDF قابلة للقراءة لمراجعة البنود التفصيلية بدقة.`
          },
          {
            role: 'user',
            content: `الدولة: ${country}\nنوع العقد: ${type}\nاسم الملف/الصورة: ${name}\nتم إرفاق صورة عقد (${name}) ولكن نموذج الرؤية غير مفعل حالياً في المزود. قدّم مراجعة استرشادية أولية للحقوق والالتزامات والتواريخ والمخاطر الشائعة لهذا النوع من العقود.`
          }
        ]
      });

      return res.json({ report: normalizeReport(null, fallbackGuidance, {}, name) });
    }

    const { chunks, truncatedByLimit } = splitContractIntoChunks(contractText);
    const chunkReports = [];

    for (let i = 0; i < chunks.length; i += 1) {
      if (i > 0) {
        await sleep(1400);
      }
      const partReport = await analyzeSingleChunk({
        chunkText: chunks[i],
        country,
        type,
        name,
        partIndex: i + 1,
        totalParts: chunks.length
      });
      chunkReports.push(partReport);
    }

    const finalReport = mergeChunkReports(chunkReports, contractText, country, type, name);
    if (chunks.length > 1 || truncatedByLimit) {
      const note = truncatedByLimit
        ? `تم تحليل أول ${MAX_CHUNKS_PER_REQUEST} أجزاء (${MAX_TOTAL_CONTRACT_CHARS} حرف) لضمان استقرار الأداء وعدم تجاوز حد الرموز.`
        : `تم تحليل العقد بالكامل عبر ${chunks.length} أجزاء متسلسلة لضمان استقرار الأداء.`;
      finalReport.risks = `${finalReport.risks}\n\n• ${note}`.trim();
    }

    return res.json({ report: finalReport });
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
أعد تقييم العقد بناءً على إجابات العميل (صح / خطأ) وأرجع كائن JSON صالحاً:
{"riskPercent":52,"riskLevel":"متوسط","summary":"...","obligations":"...","dates":"...","risks":"...","questions":["..."]}`;

    const userPrompt = `العقد: ${name} | الدولة: ${country} | النوع: ${type}
المخاطر السابقة: ${previousReport.riskLevel || 'غير محدد'} (${previousReport.riskPercent ?? 'غير محدد'}%)
البنود السابقة: ${String(previousReport.risks || '').slice(0, 500)}
إجابات العميل:
${answers.map((a, i) => `${i + 1}. ${String(a.question || '').slice(0, 150)} => ${a.answer ? 'صح' : 'خطأ'}`).join('\n')}`;

    const rawReply = await callGroq({
      model: GROQ_MODEL,
      temperature: 0.05,
      maxTokens: GROQ_MAX_TOKENS,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    });

    const parsed = safeJsonParse(rawReply);
    const notes = answers.map(a => `${a.answer ? '✓ صح' : '✗ خطأ'}: ${a.question}`).join('\n');
    const fallbackReport = {
      ...previousReport,
      answers,
      risks: `${previousReport.risks || ''}\n\nتحديث بناءً على إجاباتك:\n${notes}`.trim()
    };

    return res.json({ report: normalizeReport(parsed, rawReply, { ...fallbackReport, answers }, fallbackReport.risks) });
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
    const question = String(req.body.question || '').trim().slice(0, 1500);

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
      temperature: 0.2,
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