import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendPasswordResetEmail, signOut,
  updateProfile, getIdTokenResult
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore, doc, setDoc, getDoc, collection, addDoc, getDocs,
  query, where, deleteDoc
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyCm-amZpniObEKlLnwH-W_Nh-ookToJrA8',
  authDomain: 'sanad-93b3f.firebaseapp.com',
  projectId: 'sanad-93b3f',
  storageBucket: 'sanad-93b3f.firebasestorage.app',
  messagingSenderId: '915061620659',
  appId: '1:915061620659:web:36e9c1f5dd6a2002efd5c6',
  measurementId: 'G-TQXQ0K4ZKF'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ضع هنا رابط الباكند السحابي إذا كان مرفوعاً، مثلاً: 'https://your-backend.onrender.com'
const DEFAULT_BACKEND_URL = '';

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

function normalizeBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return `http://${cleaned}`;
}

function resolveApiBaseUrl() {
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search || '');
      const queryApi = (params.get('api') || '').trim();
      if (queryApi) {
        const normalizedQueryApi = normalizeBaseUrl(queryApi);
        localStorage.setItem('sanadApiBase', normalizedQueryApi);
        return normalizedQueryApi;
      }
    } catch {
      // تجاهل أخطاء قراءة بارامتر الرابط
    }

    if (window.SANAD_API_BASE_URL) {
      return normalizeBaseUrl(window.SANAD_API_BASE_URL);
    }
  }

  try {
    const saved = localStorage.getItem('sanadApiBase');
    if (saved && saved.trim()) {
      return normalizeBaseUrl(saved);
    }
  } catch {
    // تجاهل أخطاء التخزين المحلي
  }

  if (DEFAULT_BACKEND_URL && DEFAULT_BACKEND_URL.trim()) {
    return normalizeBaseUrl(DEFAULT_BACKEND_URL);
  }

  const host = (typeof window !== 'undefined' && window.location?.hostname) || '127.0.0.1';
  const pageProtocol = (typeof window !== 'undefined' && window.location?.protocol) || 'http:';
  const protocol = pageProtocol === 'https:' ? 'https:' : 'http:';

  if (isPrivateOrLocalHost(host)) {
    return `${protocol}//${host}:3000`;
  }

  return `${protocol}//${host}:3000`;
}

export const API_BASE_URL = resolveApiBaseUrl();

function sanitizeHeaders(rawHeaders = {}) {
  const headers = new Headers();
  const entries = rawHeaders instanceof Headers
    ? Array.from(rawHeaders.entries())
    : Object.entries(rawHeaders);

  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    const strKey = String(key);
    const strVal = String(value);
    const isLatin1 = Array.from(strVal).every(ch => ch.charCodeAt(0) <= 255);
    if (isLatin1) {
      headers.set(strKey, strVal);
    }
  }
  return headers;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 80000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function apiFetch(path, options = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً.');
  const token = await user.getIdToken();
  const headers = sanitizeHeaders(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  if (typeof FormData !== 'undefined' && options.body instanceof FormData) {
    headers.delete('Content-Type');
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const targetUrl = `${API_BASE_URL}${normalizedPath}`;
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 80000;

  let response;
  try {
    response = await fetchWithTimeout(targetUrl, {
      ...options,
      headers
    }, timeoutMs);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`انتهت مهلة الاتصال بالخادم (${targetUrl}). تأكد من أن الخادم يعمل ويستجيب من الجوال.`);
    }
    throw new Error(`تعذر الاتصال بالخادم (${targetUrl}). تأكد من تشغيل الخادم أو صحة الرابط.`);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || data.message || `خطأ في الخادم (${response.status})`);
  }
  return data;
}

export {
  auth, db, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendPasswordResetEmail, signOut,
  updateProfile, getIdTokenResult, doc, setDoc, getDoc,
  collection, addDoc, getDocs, query, where, deleteDoc
};