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

function resolveApiBaseUrl() {
  if (typeof window !== 'undefined' && window.SANAD_API_BASE_URL) {
    return String(window.SANAD_API_BASE_URL).trim().replace(/\/+$/, '');
  }
  try {
    const saved = localStorage.getItem('sanadApiBase');
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // تجاهل أخطاء التخزين المحلي
  }
  const host = (typeof window !== 'undefined' && window.location?.hostname) || 'localhost';
  return `http://${host}:3000`;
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

export async function apiFetch(path, options = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً.');
  const token = await user.getIdToken();
  const headers = sanitizeHeaders(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers
  });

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