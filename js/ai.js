import { apiFetch } from './firebase.js';

export async function analyzeContract({ country, type, name, text, file }) {
  if (file) {
    const formData = new FormData();
    formData.append('country', country);
    formData.append('type', type);
    formData.append('name', name);
    formData.append('text', text || '');
    formData.append('file', file);
    return apiFetch('/api/analyze-contract', {
      method: 'POST',
      body: formData
    });
  }

  return apiFetch('/api/analyze-contract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ country, type, name, text })
  });
}

export async function askLegalAdvisor({ country, topic, role, question }) {
  return apiFetch('/api/advisor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ country, topic, role, question })
  });
}