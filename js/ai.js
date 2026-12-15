import { apiFetch } from './firebase.js';

async function postWithRetry(path, options, retries = 1) {
  try {
    return await apiFetch(path, options);
  } catch (err) {
    const msg = String(err?.message || '');
    const isTransient =
      /network|failed to fetch|timeout|temporarily|429|502|503|504|المؤقت/i.test(msg);
    if (retries > 0 && isTransient) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return postWithRetry(path, options, retries - 1);
    }
    throw err;
  }
}

export async function analyzeContract({ country, type, name, text, file }) {
  const cleanCountry = String(country || '').trim();
  const cleanType = String(type || '').trim();
  const cleanName = String(name || '').trim() || file?.name || `${cleanType || 'عقد'} جديد`;
  const cleanText = String(text || '').trim();

  if (file) {
    const formData = new FormData();
    formData.append('country', cleanCountry);
    formData.append('type', cleanType);
    formData.append('name', cleanName);
    formData.append('text', cleanText);
    formData.append('file', file, file.name);
    return postWithRetry('/api/analyze-contract', {
      method: 'POST',
      body: formData
    });
  }

  return postWithRetry('/api/analyze-contract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      country: cleanCountry,
      type: cleanType,
      name: cleanName,
      text: cleanText
    })
  });
}

export async function askLegalAdvisor({ country, topic, role, question }) {
  return postWithRetry('/api/advisor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      country: String(country || '').trim(),
      topic: String(topic || '').trim(),
      role: String(role || '').trim(),
      question: String(question || '').trim()
    })
  });
}