import { apiFetch } from './firebase.js';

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
    return apiFetch('/api/analyze-contract', {
      method: 'POST',
      body: formData
    });
  }

  return apiFetch('/api/analyze-contract', {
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
  return apiFetch('/api/advisor', {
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