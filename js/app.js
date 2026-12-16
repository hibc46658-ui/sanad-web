'use strict';

import {
  auth, db, API_BASE_URL, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendPasswordResetEmail, signOut,
  updateProfile, getIdTokenResult, doc, setDoc, getDoc,
  collection, addDoc, getDocs, query, where, deleteDoc
} from './firebase.js';
import {
  updateEmail,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  updateDoc as fsUpdateDoc
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';
import { analyzeContract, askLegalAdvisor } from './ai.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const API_BASE = String(API_BASE_URL || '').replace(/\/+$/, '');
const countries = ['السعودية', 'البحرين', 'الإمارات', 'الكويت', 'عُمان', 'قطر'];
const ALLOWED_UPLOAD_EXTS = ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'txt', 'doc', 'docx'];

const pageNames = {
  overview: 'الرئيسية',
  profile: 'ملفي الشخصي',
  advisor: 'المستشار القانوني',
  analyze: 'تحليل عقد',
  contracts: 'العقود المحفوظة',
  clients: 'إدارة العملاء',
  laws: 'الدول والأنظمة'
};

const defaultLawGuides = {
  'السعودية__نظام العمل': {
    title: 'نظام العمل السعودي (العمل والالتزامات التعاقدية)',
    summary: '• يُوثق عقد العمل كتابة ويُحدد الأجر والمدة والواجبات بدقة.\n• تُراعى فترات التجربة والإشعار والإجازات ومكافأة نهاية الخدمة ونظام التأمينات الاجتماعية.\n• تُعدّ التسوية الودية ومنصة التسوية العمالية خطوة أولى مهمة قبل اللجوء للقضاء العمالي.'
  },
  'السعودية__نظام الإيجار': {
    title: 'تنظيم الإيجار العقاري في السعودية (إيجار)',
    summary: '• يُعتمد توثيق عقود الإيجار السكنية والتجارية عبر منصة إيجار لتنظيم الالتزامات والسند التنفيذي.\n• يُراجع بوضوح قيمة الأجرة ودورية السداد والتجديد التلقائي أو الإشعار بعدم التجديد ومسؤولية الصيانة.'
  },
  'السعودية__النظام التجاري والشركات': {
    title: 'نظام الشركات والأنظمة التجارية في السعودية',
    summary: '• تُنظّم الكيانات التجارية وفق نظام الشركات وحقوق الشركاء أو المساهمين وتوزيع الأرباح والمسؤوليات.\n• يُنصح بالتحقق من صلاحيات التوقيع والتفويض وبنود الخروج أو حل النزاعات التجارية.'
  },
  'السعودية__العقود والخدمات': {
    title: 'أحكام العقود والخدمات والالتزامات في السعودية',
    summary: '• العقد شريعة المتعاقدين متى استوفى أركانه وشروطه دون مخالفة للأنظمة.\n• يُدقق في نطاق الخدمات ومعايير التسليم والغرامات وحالات الإخلال أو القوة القاهرة.'
  },
  'السعودية__المطالبات والمنازعات': {
    title: 'المطالبات المالية وإجراءات التقاضي في السعودية',
    summary: '• يُحفظ أصل العقد وفواتير السداد والمراسلات الموثقة لإثبات الحقوق.\n• تُراعى الاختصاصات القضائية والمدد النظامية والإخطارات المسبقة قبل رفع الدعوى.'
  }
};

function buildDefaultLawEntry(country, topic) {
  const key = `${country}__${topic}`;
  if (defaultLawGuides[key]) return { ...defaultLawGuides[key] };
  return {
    title: `${topic} — ${country}`,
    summary: `• إطار استرشادي أولي لـ (${topic}) في (${country}).\n• راجع البنود المتعلقة بالمدة، الالتزامات المالية، شروط الإنهاء أو التجديد، وآلية حل النزاعات.\n• يمكنك لمدير النظام تخصيص وتحديث هذا النص مباشرة من لوحة التحكم.`
  };
}

let currentUser = null;
let currentProfile = null;
let currentRole = 'client';
let currentPage = 'overview';
let pageHistory = [];
let selectedFile = null;
let contracts = [];
let clients = [];
let helpRequests = [];
let broadcastNotices = [];
let notifications = [];
let lawGuidesMap = {};
let selectedLawCountry = 'السعودية';
let selectedLawTopic = 'نظام العمل';
let selectedClientFilter = null;
let activeClientsSection = 'registered';
let chatState = { country: '', topic: '', role: '' };

let pendingDraftContract = null;
let activeAnalysisContext = {
  contractId: null,
  name: '',
  country: '',
  type: '',
  startDate: '',
  endDate: '',
  alertEnabled: false,
  report: {},
  answers: {}
};

function escapeHTML(value) {
  const amp = '&' + 'amp;';
  const lt = '&' + 'lt;';
  const gt = '&' + 'gt;';
  const quot = '&' + 'quot;';
  const apos = String.fromCharCode(38, 35, 51, 57, 59);
  const singleQuote = String.fromCharCode(39);

  return String(value ?? '')
    .split('&').join(amp)
    .split('<').join(lt)
    .split('>').join(gt)
    .split('"').join(quot)
    .split(singleQuote).join(apos);
}

function formatFieldText(value, fallback = 'غير متاح') {
  if (value === null || value === undefined || value === '') return fallback;
  if (Array.isArray(value)) {
    const items = value
      .map(item => (typeof item === 'object' ? JSON.stringify(item) : String(item)))
      .filter(Boolean);
    return items.length ? items.join('\n• ') : fallback;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).map(
      ([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`
    );
    return entries.length ? entries.join('\n') : fallback;
  }
  const text = String(value).trim();
  return text || fallback;
}

function parsePercentValue(value, fallback = 45) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, Math.round(value)));
  }
  const cleaned = Number(String(value ?? '').replace('%', '').trim());
  if (Number.isFinite(cleaned)) {
    return Math.max(0, Math.min(100, Math.round(cleaned)));
  }
  return fallback;
}

function resolveRiskLevelLabel(rawLevel, percent) {
  const txt = String(rawLevel || '').trim();
  if (txt.includes('مرتفع') || txt.toLowerCase().includes('high')) return 'مرتفع';
  if (txt.includes('متوسط') || txt.toLowerCase().includes('medium')) return 'متوسط';
  if (txt.includes('منخفض') || txt.toLowerCase().includes('low')) return 'منخفض';
  if (percent >= 65) return 'مرتفع';
  if (percent >= 35) return 'متوسط';
  return 'منخفض';
}

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 4200);
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    if (!button.dataset.oldText) {
      button.dataset.oldText = button.innerHTML;
    }
    button.disabled = true;
    button.innerHTML = `<i class="bi bi-hourglass-split"></i> ${escapeHTML(label || 'جارٍ التنفيذ...')}`;
  } else {
    button.disabled = false;
    if (button.dataset.oldText !== undefined) {
      button.innerHTML = button.dataset.oldText;
      delete button.dataset.oldText;
    }
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 80000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    const data = await resp.json().catch(() => ({}));
    return { resp, data };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بالخادم؛ تحقق من اتصال الجوال والشبكة.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isMobileLayout() {
  return window.innerWidth <= 991;
}

function ensureVerticalSlideStyle() {
  if (document.getElementById('sanadVerticalSidebarStyle')) return;
  const style = document.createElement('style');
  style.id = 'sanadVerticalSidebarStyle';
  style.textContent = `
    #sidebar.vertical-slide {
      transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease !important;
      will-change: transform;
      touch-action: pan-y;
    }
    @media (max-width: 991px) {
      #sidebar.vertical-slide {
        left: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        top: auto !important;
        width: 100% !important;
        max-height: 78vh !important;
        overflow-y: auto !important;
        -webkit-overflow-scrolling: touch;
      }
      #sidebar.vertical-slide:not(.vertical-open) {
        transform: translateY(100%) !important;
      }
      #sidebar.vertical-slide.from-top:not(.vertical-open) {
        transform: translateY(-100%) !important;
      }
      #sidebar.vertical-slide.vertical-open {
        transform: translateY(0) !important;
      }
    }
    @media (min-width: 992px) {
      #sidebar.vertical-slide:not(.vertical-open) {
        transform: translateY(100%) !important;
      }
      #sidebar.vertical-slide.from-top:not(.vertical-open) {
        transform: translateY(-100%) !important;
      }
      #sidebar.vertical-slide.vertical-open {
        transform: translateY(0) !important;
      }
    }
  `;
  document.head.appendChild(style);
}

function setVerticalSidebarOpen(openState) {
  const sidebar = $('#sidebar');
  if (!sidebar) return;
  ensureVerticalSlideStyle();
  sidebar.classList.add('vertical-slide');
  sidebar.classList.toggle('vertical-open', Boolean(openState));
}

function closeSidebar() {
  $('#sidebar')?.classList.remove('open');
  setVerticalSidebarOpen(false);
  $('#sidebarScrim')?.classList.remove('show');
}

function toggleSidebarMenu() {
  const sidebar = $('#sidebar');
  const scrim = $('#sidebarScrim');
  const shell = $('.app-shell');
  if (!sidebar) return;

  if (isMobileLayout()) {
    const willOpen = !sidebar.classList.contains('open') && !sidebar.classList.contains('vertical-open');
    sidebar.classList.toggle('open', willOpen);
    setVerticalSidebarOpen(willOpen);
    scrim?.classList.toggle('show', willOpen);
  } else {
    const collapsed = shell?.classList.toggle('sidebar-collapsed');
    setVerticalSidebarOpen(!collapsed);
    localStorage.setItem('sanadSidebarCollapsed', String(Boolean(collapsed)));
  }
}

function updateBackButtonsState() {
  const canGoBack = pageHistory.length > 0 || (currentPage === 'contracts' && Boolean(selectedClientFilter));
  if ($('#backPageBtn')) {
    $('#backPageBtn').classList.toggle('disabled', !canGoBack);
    $('#backPageBtn').setAttribute('aria-disabled', String(!canGoBack));
  }
}

function syncAnalyzeNavVisibility() {
  $$('#sidebar [data-page="analyze"], #sideNav [data-page="analyze"]').forEach(el => {
    el.classList.remove('d-none');
  });
}

function setClientsSection(sectionName = 'registered') {
  activeClientsSection = sectionName;
  $$('.clients-panel-section').forEach(sec => {
    sec.classList.toggle('d-none', sec.id !== 'clientsSection-' + sectionName);
  });
  $$('#clientsSectionTabs [data-clients-section]').forEach(btn => {
    const active = btn.dataset.clientsSection === sectionName;
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-outline-soft', !active);
  });
  $$('#clientsSubmenu .nav-sublink').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.clientsSection === sectionName);
  });

  if (sectionName === 'registered') renderClients();
  if (sectionName === 'help') renderAdminHelpRequests();
  if (sectionName === 'broadcast') renderAdminBroadcasts();
}

function toggleClientsSubmenu(forceOpen = null) {
  const submenu = $('#clientsSubmenu');
  const arrow = $('#clientsSubmenuArrow');
  const btn = $('#toggleClientsSubmenuBtn');
  if (!submenu) return;
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : submenu.classList.contains('d-none');
  submenu.classList.toggle('d-none', !shouldOpen);
  arrow?.classList.toggle('rotated', shouldOpen);
  btn?.setAttribute('aria-expanded', String(shouldOpen));
}

$('#toggleClientsSubmenuBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  toggleClientsSubmenu();
});

$$('[data-clients-section]').forEach(btn => {
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const sec = btn.dataset.clientsSection || 'registered';
    toggleClientsSubmenu(true);
    if (currentPage !== 'clients') {
      setPage('clients');
    }
    setClientsSection(sec);
    if (isMobileLayout()) closeSidebar();
  });
});

function setPage(page, options = {}) {
  const { recordHistory = true } = options;
  if (page === 'clients' && currentRole !== 'admin') {
    toast('هذه الصفحة مخصصة لمدير النظام');
    return;
  }
  if (!$('#page-' + page)) return;

  if (recordHistory && currentPage && currentPage !== page) {
    pageHistory.push(currentPage);
  }

  currentPage = page;
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
  $$('.nav-link[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const pageLabel = $('#currentPageName');
  if (pageLabel) pageLabel.textContent = pageNames[page] || 'سند';
  if (isMobileLayout()) closeSidebar();
  updateBackButtonsState();
  syncAnalyzeNavVisibility();

  if (page === 'overview') renderStats();
  if (page === 'analyze') getContractScannerBox();
  if (page === 'profile') populateProfileForm();
  if (page === 'contracts') {
    renderClientFilterBanner();
    renderContracts();
  }
  if (page === 'clients') {
    setClientsSection(activeClientsSection || 'registered');
    renderAdminCountsBadges();
  }
  if (page === 'laws') {
    renderLawViewer();
  }
}

function goBackPage() {
  if (currentPage === 'contracts' && selectedClientFilter) {
    selectedClientFilter = null;
    renderClientFilterBanner();
    const prevClientPage = pageHistory.pop();
    if (prevClientPage === 'clients') {
      setPage('clients', { recordHistory: false });
      return;
    }
    if (prevClientPage) {
      setPage(prevClientPage, { recordHistory: false });
      return;
    }
  }

  const prev = pageHistory.pop();
  if (prev) {
    setPage(prev, { recordHistory: false });
  } else if (currentPage !== 'overview') {
    setPage('overview', { recordHistory: false });
  } else {
    toast('أنت بالفعل في الصفحة الرئيسية');
  }
}

$('#backPageBtn')?.addEventListener('click', goBackPage);
$$('.back-page-btn').forEach(btn => btn.addEventListener('click', goBackPage));
$('#backFromClientContractsBtn')?.addEventListener('click', () => {
  selectedClientFilter = null;
  renderClientFilterBanner();
  setPage('clients', { recordHistory: false });
});

function setAuthScreen() {
  $('#appView')?.classList.add('d-none');
  $('#authView')?.classList.remove('d-none');
  $('#registerForm')?.classList.add('d-none');
  $('#loginForm')?.classList.remove('d-none');
  $('#showRegisterBtn')?.classList.remove('d-none');
  $('.auth-divider')?.classList.remove('d-none');
}

function showLoginMode() {
  $('#loginForm')?.classList.remove('d-none');
  $('#registerForm')?.classList.add('d-none');
  $('#showRegisterBtn')?.classList.remove('d-none');
  $('.auth-divider')?.classList.remove('d-none');
}

function showRegisterMode() {
  $('#loginForm')?.classList.add('d-none');
  $('#registerForm')?.classList.remove('d-none');
  $('#showRegisterBtn')?.classList.add('d-none');
  $('.auth-divider')?.classList.add('d-none');
}

function applyRoleUI(role) {
  const isAdmin = role === 'admin';

  $('#helpBtn')?.classList.toggle('d-none', isAdmin);
  $('#notificationsBtn')?.classList.toggle('d-none', isAdmin);
  $('#adminLawEditorBox')?.classList.toggle('d-none', !isAdmin);
  $('#adminClientsNavGroup')?.classList.toggle('d-none', !isAdmin);
  syncAnalyzeNavVisibility();

  $('#overviewQuickAnalyzeBox')?.remove();

  const banner = $('#overviewBanner');
  const eyebrow = $('#overviewEyebrow');
  const title = $('#overviewTitle');
  const subtitle = $('#overviewSubtitle');

  if (banner) banner.classList.toggle('admin-banner', isAdmin);

  if (isAdmin) {
    if ($('#sidebarBrandSub')) $('#sidebarBrandSub').textContent = 'لوحة إدارة النظام والعملاء';
    if ($('#navCaptionText')) $('#navCaptionText').textContent = 'قائمة الإدارة';
    if ($('#contractsNavLabel')) $('#contractsNavLabel').textContent = 'سجل العقود المحفوظة';
    if ($('#recentContractsTitle')) $('#recentContractsTitle').innerHTML = '<i class="bi bi-clock-history"></i> أحدث العقود المحفوظة في النظام';
    if (eyebrow) eyebrow.innerHTML = '<i class="bi bi-shield-lock"></i> ADMIN OVERVIEW';
    if (title) title.innerHTML = 'لوحة متابعة مدير النظام <span>🛡️</span>';
    if (subtitle) subtitle.textContent = 'نظرة سريعة على مؤشرات النظام وآخر العقود. استخدم القائمة الجانبية للانتقال لأي قسم.';
  } else {
    if ($('#sidebarBrandSub')) $('#sidebarBrandSub').textContent = 'المستشار القانوني الاسترشادي';
    if ($('#navCaptionText')) $('#navCaptionText').textContent = 'القائمة الرئيسية';
    if ($('#contractsNavLabel')) $('#contractsNavLabel').textContent = 'العقود المحفوظة';
    if ($('#recentContractsTitle')) $('#recentContractsTitle').innerHTML = '<i class="bi bi-clock-history"></i> أحدث العقود المحفوظة';
    if (eyebrow) eyebrow.innerHTML = '<i class="bi bi-sparkles"></i> OVERVIEW';
    if (title) title.innerHTML = 'أهلاً بك في سند <span>👋</span>';
    if (subtitle) subtitle.textContent = 'نظرة سريعة على المؤشرات وآخر العقود المحفوظة.';
  }

  renderStats();
}

function populateProfileForm() {
  if (!currentUser) return;
  if ($('#profileNameInput')) {
    $('#profileNameInput').value = currentProfile?.name || currentUser.displayName || '';
  }
  if ($('#profilePhoneInput')) {
    $('#profilePhoneInput').value = currentProfile?.phone || '';
  }
  if ($('#profileEmailInput')) {
    $('#profileEmailInput').value = currentUser.email || currentProfile?.email || '';
  }
}

function enterApp(user, profile, role) {
  currentUser = user;
  currentProfile = profile || {};
  currentRole = role;
  selectedClientFilter = null;
  pageHistory = [];
  activeClientsSection = 'registered';

  const displayName =
    currentProfile.name ||
    user.displayName ||
    (user.email ? user.email.split('@')[0] : 'مستخدم');

  $('#authView')?.classList.add('d-none');
  $('#appView')?.classList.remove('d-none');
  if ($('#userName')) $('#userName').textContent = displayName;
  if ($('#userRole')) $('#userRole').textContent = role === 'admin' ? 'مدير النظام' : 'عميل';
  if ($('#userAvatar')) $('#userAvatar').textContent = displayName.slice(0, 1);
  if ($('#topAvatar')) $('#topAvatar').textContent = displayName.slice(0, 1);

  $$('.admin-only').forEach(el => el.classList.toggle('d-none', role !== 'admin'));
  applyRoleUI(role);
  populateProfileForm();
  renderLawViewer();

  renderAll().catch(err => {
    console.error(err);
    toast('تعذر تحميل بعض البيانات من Firebase');
  });
  setPage('overview', { recordHistory: false });
}

function riskClass(value) {
  return value === 'مرتفع' ? 'badge-soft' : value === 'متوسط' ? 'badge-medium' : 'badge-safe';
}

function formatDate(value) {
  if (!value) return '—';
  if (typeof value === 'string') return value;
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('ar-SA');
}

function formatRiskMetric(value) {
  if (value === null || value === undefined || value === '') return '45%';
  const str = String(value).trim();
  return str.endsWith('%') ? str : `${str}%`;
}

function contractNeedsReview(contract) {
  if (!contract) return false;
  if (contract.needsReview === true) return true;
  if (contract.riskLevel === 'مرتفع') return true;
  const pct = Number(String(contract.riskPercent ?? '').replace('%', ''));
  if (!Number.isNaN(pct) && pct >= 60) return true;
  const risksText = formatFieldText(contract.report?.risks, '');
  return Boolean(risksText && risksText !== 'غير متاح' && contract.riskLevel === 'مرتفع');
}

function getDaysUntilDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const end = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffMs = end.getTime() - today.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

function getContractExpiryStatus(contract) {
  if (!contract?.endDate) return null;
  const days = getDaysUntilDate(contract.endDate);
  if (days === null) return null;

  if (days <= 0) {
    return {
      expired: true,
      urgent3Days: false,
      daysRemaining: 0,
      badgeText: 'العقد انتهى',
      badgeClass: 'badge-soft',
      alertText: `العقد «${contract.name}» انتهى (${contract.endDate}).`
    };
  }

  if (days <= 3) {
    return {
      expired: false,
      urgent3Days: true,
      daysRemaining: days,
      badgeText: `متبقي ${days} ${days === 1 ? 'يوم' : 'أيام'}`,
      badgeClass: 'badge-medium',
      alertText: `تنبيه: متبقي ${days} ${days === 1 ? 'يوم' : 'أيام'} على انتهاء العقد «${contract.name}» (${contract.endDate}).`
    };
  }

  return {
    expired: false,
    urgent3Days: false,
    daysRemaining: days,
    badgeText: `متبقي ${days} يوم`,
    badgeClass: 'badge-safe',
    alertText: ''
  };
}

function getActiveContractAlerts() {
  return contracts
    .filter(c => c.alertEnabled && c.endDate)
    .map(c => ({ contract: c, status: getContractExpiryStatus(c) }))
    .filter(item => item.status && (item.status.expired || item.status.urgent3Days));
}

function renderStats() {
  if ($('#statContracts')) $('#statContracts').textContent = contracts.length;
  if ($('#statAnalyzed')) $('#statAnalyzed').textContent = contracts.filter(c => c.status === 'مكتمل').length;
  if ($('#statRisk')) $('#statRisk').textContent = contracts.filter(contractNeedsReview).length;
  if ($('#statClients')) $('#statClients').textContent = clients.length;
  if ($('#statAdminHelp')) $('#statAdminHelp').textContent = helpRequests.length;

  const statsGrid = $('#page-overview .stats-grid');
  if (!statsGrid) return;

  let analyzeCard = $('#overviewAnalyzeStatCard');
  if (!analyzeCard) {
    analyzeCard = document.createElement('article');
    analyzeCard.id = 'overviewAnalyzeStatCard';
    analyzeCard.className = 'stat-card clickable-stat';
    analyzeCard.setAttribute('role', 'button');
    analyzeCard.setAttribute('tabindex', '0');
    analyzeCard.innerHTML = `
      <div class="stat-top">
        <span>تحليل عقد</span>
        <div class="stat-icon blue"><i class="bi bi-file-earmark-medical"></i></div>
      </div>
      <div class="analyze-card-body">
        <span class="analyze-cta-badge"><i class="bi bi-arrow-up-left"></i> ابدأ الآن</span>
        <span class="analyze-plus-circle" aria-hidden="true"><i class="bi bi-plus-lg"></i></span>
      </div>
      <small><i class="bi bi-cpu"></i> فتح صفحة تحليل العقود</small>
    `;

    const openAnalyzePage = () => setPage('analyze');
    analyzeCard.addEventListener('click', openAnalyzePage);
    analyzeCard.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openAnalyzePage();
      }
    });

    statsGrid.appendChild(analyzeCard);
  }
}

$('#overviewReviewCard')?.addEventListener('click', () => {
  const reviewList = contracts.filter(contractNeedsReview);
  if (!reviewList.length) {
    toast('لا يوجد عقود تحتاج مراجعة');
    return;
  }
  selectedClientFilter = null;
  if ($('#riskFilter')) $('#riskFilter').value = 'review';
  setPage('contracts');
});

function renderAdminCountsBadges() {
  if (currentRole !== 'admin') return;
  const clientsBadge = $('#adminClientsCountBadge');
  const messagesBadge = $('#adminMessagesCountBadge');
  const pendingPill = $('#adminHelpPendingPill');
  const sidebarBadge = $('#sidebarAdminHelpBadge');

  const totalMessages = helpRequests.length;
  const pendingMessages = helpRequests.filter(r => r.status !== 'answered').length;

  if (clientsBadge) {
    clientsBadge.innerHTML = `<i class="bi bi-people"></i> العملاء: ${clients.length}`;
  }
  if (messagesBadge) {
    messagesBadge.innerHTML = `<i class="bi bi-envelope"></i> الرسائل: ${totalMessages} (بانتظار الرد: ${pendingMessages})`;
  }
  if (pendingPill) {
    if (pendingMessages > 0) {
      pendingPill.textContent = String(pendingMessages);
      pendingPill.classList.remove('d-none');
    } else {
      pendingPill.classList.add('d-none');
    }
  }
  if (sidebarBadge) {
    if (pendingMessages > 0) {
      sidebarBadge.textContent = String(pendingMessages);
      sidebarBadge.classList.remove('d-none');
    } else {
      sidebarBadge.classList.add('d-none');
    }
  }
}

function renderRecent() {
  const tbody = $('#recentRows');
  if (!tbody) return;
  const list = contracts
    .slice()
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .slice(0, 5);

  tbody.innerHTML = list.length
    ? list.map(c => {
      const exp = c.alertEnabled ? getContractExpiryStatus(c) : null;
      return `
        <tr>
          <td>
            <b><i class="bi bi-file-earmark-text"></i> ${escapeHTML(c.name)}</b>
            <div class="tiny">${escapeHTML(c.status || 'محفوظ')}</div>
          </td>
          <td>${escapeHTML(c.country)}</td>
          <td>${escapeHTML(c.type)}</td>
          <td>
            <span class="${exp ? exp.badgeClass : riskClass(c.riskLevel)}">
              <i class="bi bi-shield"></i> ${escapeHTML(exp ? exp.badgeText : (c.riskLevel || 'غير متاح'))}
            </span>
          </td>
          <td>${escapeHTML(formatDate(c.createdAt))}</td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="5" class="empty"><i class="bi bi-inbox"></i> لا توجد عقود محفوظة حتى الآن.</td></tr>';
}

function renderClientFilterBanner() {
  const banner = $('#clientFilterBanner');
  const label = $('#clientFilterLabel');
  if (!banner || !label) return;

  if (selectedClientFilter) {
    banner.classList.remove('d-none');
    label.textContent = `عقود العميل: ${selectedClientFilter.name || 'عميل'} (${selectedClientFilter.email || ''})`;
  } else {
    banner.classList.add('d-none');
  }
  updateBackButtonsState();
}

function renderContractExpiryAlerts() {
  const box = $('#contractExpiryAlertsBox');
  if (!box) return;
  const activeAlerts = getActiveContractAlerts();
  if (!activeAlerts.length) {
    box.classList.add('d-none');
    box.innerHTML = '';
    return;
  }

  box.classList.remove('d-none');
  box.innerHTML = activeAlerts.map(({ status }) => `
    <div class="analysis-section-box ${status.expired ? 'expiry-alert-expired' : 'expiry-alert-soon'}">
      <div class="d-flex align-items-center gap-2">
        <i class="bi ${status.expired ? 'bi-exclamation-octagon-fill text-danger' : 'bi-alarm-fill text-warning'} fs-5"></i>
        <strong>${escapeHTML(status.alertText)}</strong>
      </div>
    </div>
  `).join('');
}

function openClientContracts(client) {
  if (!client) return;
  selectedClientFilter = {
    uid: client.uid,
    name: client.name || 'عميل',
    email: client.email || ''
  };
  setPage('contracts');
}

$('#clearClientFilterBtn')?.addEventListener('click', () => {
  selectedClientFilter = null;
  renderClientFilterBanner();
  renderContracts();
});

function renderContracts() {
  const tbody = $('#contractRows');
  if (!tbody) return;
  renderClientFilterBanner();
  renderContractExpiryAlerts();

  const queryText = ($('#contractSearch')?.value || '').trim().toLowerCase();
  const filter = $('#riskFilter')?.value || 'all';

  const list = contracts
    .filter(c => {
      if (!selectedClientFilter) return true;
      return c.ownerUid === selectedClientFilter.uid;
    })
    .filter(c => `${c.name || ''} ${c.country || ''} ${c.type || ''} ${c.ownerEmail || ''}`.toLowerCase().includes(queryText))
    .filter(c => {
      if (filter === 'all') return true;
      if (filter === 'review') return contractNeedsReview(c);
      if (filter === 'high') return c.riskLevel === 'مرتفع';
      if (filter === 'medium') return c.riskLevel === 'متوسط';
      if (filter === 'low') return c.riskLevel === 'منخفض';
      return true;
    })
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

  tbody.innerHTML = list.length
    ? list.map(c => {
      const exp = getContractExpiryStatus(c);
      const datesText = (c.startDate || c.endDate)
        ? `<div class="contract-dates-stack">
             <span><b>البداية:</b> ${escapeHTML(c.startDate || '—')}</span>
             <span><b>الانتهاء:</b> ${escapeHTML(c.endDate || '—')}</span>
           </div>`
        : '<span class="tiny">غير محدد</span>';

      const alertControl = c.endDate
        ? `
          <div class="contract-alert-stack">
            <button type="button" class="btn btn-sm ${c.alertEnabled ? 'btn-success' : 'btn-outline-soft'}" data-toggle-alert="${escapeHTML(c.id)}">
              <i class="bi bi-bell${c.alertEnabled ? '-fill' : ''}"></i> ${c.alertEnabled ? 'التنبيه مفعّل' : 'تفعيل التنبيه'}
            </button>
            ${exp ? `<span class="${exp.badgeClass}">${escapeHTML(exp.badgeText)}</span>` : ''}
          </div>
        `
        : '<span class="tiny">أضف تاريخ انتهاء</span>';

      return `
        <tr>
          <td class="contract-title-cell">
            <div class="contract-main-name">${escapeHTML(c.name)}</div>
            <div class="tiny text-truncate">${escapeHTML(c.ownerEmail || '')}</div>
          </td>
          <td class="contract-meta-cell">
            <div class="fw-bold">${escapeHTML(c.country || '—')}</div>
            <div class="tiny">${escapeHTML(c.type || '—')}</div>
          </td>
          <td>${datesText}</td>
          <td>${alertControl}</td>
          <td><span class="${riskClass(c.riskLevel)}">${escapeHTML(c.riskLevel || 'غير متاح')}</span></td>
          <td>
            <div class="contract-actions-group">
              <button class="icon-btn" type="button" data-view-contract="${escapeHTML(c.id)}" title="عرض التقرير">
                <i class="bi bi-eye"></i>
              </button>
              <button class="icon-btn" type="button" data-delete-contract="${escapeHTML(c.id)}" title="حذف السجل">
                <i class="bi bi-trash"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="6" class="empty"><i class="bi bi-search"></i> لا توجد عقود محفوظة مطابقة.</td></tr>';

  $$('[data-toggle-alert]', tbody).forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleAlert;
      const item = contracts.find(x => x.id === id);
      if (!item) return;
      const nextEnabled = !item.alertEnabled;
      try {
        await fsUpdateDoc(doc(db, 'contracts', id), { alertEnabled: nextEnabled });
        item.alertEnabled = nextEnabled;
        renderContracts();
        renderRecent();
        renderNotificationsBadge();
        toast(nextEnabled ? 'تم تفعيل تنبيه انتهاء العقد' : 'تم إيقاف تنبيه العقد');
      } catch (err) {
        console.error(err);
        toast('تعذر تحديث حالة التنبيه');
      }
    });
  });

  $$('[data-view-contract]', tbody).forEach(btn => {
    btn.addEventListener('click', () => {
      const record = contracts.find(item => item.id === btn.dataset.viewContract);
      if (!record) return;
      setPage('analyze');
      renderAnalysis(
        { report: record.report || {} },
        record.name,
        record.country,
        record.type,
        record.id,
        record.questionAnswers || {},
        {
          saved: true,
          startDate: record.startDate || '',
          endDate: record.endDate || '',
          alertEnabled: Boolean(record.alertEnabled)
        }
      );
    });
  });

  $$('[data-delete-contract]', tbody).forEach(btn => {
    btn.addEventListener('click', () => deleteContract(btn.dataset.deleteContract));
  });
}

function renderClients() {
  const tbody = $('#clientRows');
  if (currentRole !== 'admin' || !tbody) return;
  tbody.innerHTML = clients.length
    ? clients.map(c => {
      const count = contracts.filter(x => x.ownerUid === c.uid).length;
      return `
        <tr class="client-row-clickable" data-client-uid="${escapeHTML(c.uid)}" title="اضغط لعرض عقود العميل">
          <td><b><i class="bi bi-person-circle"></i> ${escapeHTML(c.name || 'عميل')}</b></td>
          <td>${escapeHTML(c.email || '')}</td>
          <td>${escapeHTML(c.phone || '—')}</td>
          <td><span class="badge bg-primary">${count} عقد</span></td>
          <td>
            <button type="button" class="btn btn-sm btn-outline-soft view-client-contracts-btn" data-client-uid="${escapeHTML(c.uid)}">
              <i class="bi bi-folder2-open"></i> عرض العقود
            </button>
          </td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="5" class="empty"><i class="bi bi-people"></i> لا يوجد عملاء مسجلون.</td></tr>';

  $$('tr[data-client-uid]', tbody).forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('.view-client-contracts-btn')) return;
      const clientObj = clients.find(item => item.uid === row.dataset.clientUid);
      if (clientObj) openClientContracts(clientObj);
    });
  });

  $$('.view-client-contracts-btn', tbody).forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const clientObj = clients.find(item => item.uid === btn.dataset.clientUid);
      if (clientObj) openClientContracts(clientObj);
    });
  });
}

function renderNotificationsBadge() {
  const badge = $('#notifBadge');
  if (!badge) return;
  const unreadReplies = notifications.filter(n => !n.notificationSeen).length;
  const unreadBroadcasts = broadcastNotices.filter(b => {
    const seenList = Array.isArray(b.seenBy) ? b.seenBy : [];
    return currentUser && !seenList.includes(currentUser.uid);
  }).length;
  const expiryAlertsCount = getActiveContractAlerts().length;
  const totalUnread = unreadReplies + unreadBroadcasts + expiryAlertsCount;

  if (totalUnread > 0) {
    badge.textContent = String(totalUnread);
    badge.classList.remove('d-none');
  } else {
    badge.classList.add('d-none');
  }
}

function renderNotificationsModal() {
  const listEl = $('#notificationsList');
  if (!listEl) return;

  const expiryItems = getActiveContractAlerts();
  const expiryHtml = expiryItems.length
    ? expiryItems.map(({ status }) => `
      <div class="analysis-section-box ${status.expired ? 'expiry-alert-expired' : 'expiry-alert-soon'}">
        <div class="d-flex justify-content-between align-items-center mb-1">
          <b><i class="bi bi-calendar-event"></i> تنبيه مدة العقد</b>
          <span class="badge ${status.expired ? 'bg-danger' : 'bg-warning text-dark'}">${escapeHTML(status.badgeText)}</span>
        </div>
        <p class="mb-0">${escapeHTML(status.alertText)}</p>
      </div>
    `).join('')
    : '<div class="tiny mb-2">لا توجد تنبيهات عقود عاجلة حالياً.</div>';

  const repliesHtml = notifications.length
    ? notifications.map(item => `
      <div class="analysis-section-box">
        <div class="d-flex justify-content-between align-items-center mb-1">
          <b><i class="bi bi-reply-fill"></i> رد الإدارة على طلب المساعدة</b>
          <span class="badge ${item.notificationSeen ? 'bg-secondary' : 'bg-success'}">
            ${item.notificationSeen ? 'مقروء' : 'جديد'}
          </span>
        </div>
        <div class="tiny mb-2">رسالتك: ${escapeHTML(item.message || '')}</div>
        <p class="mb-2" style="white-space:pre-wrap"><strong>الرد:</strong> ${escapeHTML(item.adminReply || '')}</p>
        <div class="d-flex justify-content-between align-items-center">
          <span class="tiny">${escapeHTML(formatDate(item.repliedAt || item.createdAt))}</span>
          ${!item.notificationSeen ? `<button type="button" class="btn btn-sm btn-outline-soft" data-mark-seen="${escapeHTML(item.id)}">تحديد كمقروء</button>` : ''}
        </div>
      </div>
    `).join('')
    : '<div class="tiny">لا توجد ردود على طلبات المساعدة حالياً.</div>';

  const updatesHtml = broadcastNotices.length
    ? broadcastNotices.map(b => {
      const seenList = Array.isArray(b.seenBy) ? b.seenBy : [];
      const isSeen = currentUser ? seenList.includes(currentUser.uid) : true;
      return `
        <div class="analysis-section-box">
          <div class="d-flex justify-content-between align-items-center mb-1">
            <b><i class="bi bi-megaphone-fill"></i> ${escapeHTML(b.title || 'تحديث وإشعار')}</b>
            <span class="badge ${isSeen ? 'bg-secondary' : 'bg-primary'}">${escapeHTML(b.category || 'تحديثات')}</span>
          </div>
          <p class="mb-2" style="white-space:pre-wrap">${escapeHTML(b.message || '')}</p>
          <div class="d-flex justify-content-between align-items-center">
            <span class="tiny">${escapeHTML(formatDate(b.createdAt))}</span>
            ${!isSeen ? `<button type="button" class="btn btn-sm btn-outline-soft" data-mark-broadcast-seen="${escapeHTML(b.id)}">تحديد كمقروء</button>` : ''}
          </div>
        </div>
      `;
    }).join('')
    : '<div class="tiny">لا توجد أخبار أو تحديثات جديدة حالياً.</div>';

  listEl.innerHTML = `
    <div class="notif-group-block">
      <div class="notif-group-title"><i class="bi bi-calendar-check"></i> تنبيهات العقود</div>
      ${expiryHtml}
    </div>

    <div class="notif-group-block mt-3">
      <div class="notif-group-title"><i class="bi bi-chat-left-quote"></i> ردود المساعدة</div>
      ${repliesHtml}
    </div>

    <div class="notif-group-block mt-3">
      <div class="notif-group-title"><i class="bi bi-newspaper"></i> الأخبار والتحديثات</div>
      ${updatesHtml}
    </div>
  `;

  $$('[data-mark-seen]', listEl).forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = String(btn.dataset.markSeen || '').trim();
      if (!id) return;
      try {
        await setDoc(doc(db, 'helpRequests', id), { notificationSeen: true }, { merge: true });
        await loadHelpAndNotifications();
        renderNotificationsModal();
      } catch (e) {
        console.error(e);
        toast('تعذر تحديث حالة الإشعار');
      }
    });
  });

  $$('[data-mark-broadcast-seen]', listEl).forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = String(btn.dataset.markBroadcastSeen || '').trim();
      if (!id || !currentUser) return;
      const target = broadcastNotices.find(x => x.id === id);
      const nextSeen = Array.from(new Set([...(target?.seenBy || []), currentUser.uid]));
      try {
        await setDoc(doc(db, 'broadcastNotifications', id), { seenBy: nextSeen }, { merge: true });
        await loadHelpAndNotifications();
        renderNotificationsModal();
      } catch (e) {
        console.error(e);
        toast('تعذر تحديث حالة الإشعار');
      }
    });
  });
}

function renderAdminBroadcasts() {
  const list = $('#adminBroadcastsList');
  if (currentRole !== 'admin' || !list) return;
  if (!broadcastNotices.length) {
    list.innerHTML = '<div class="empty"><i class="bi bi-megaphone"></i> لم يتم إرسال إشعارات عامة للعملاء بعد.</div>';
    return;
  }

  list.innerHTML = broadcastNotices.map(b => `
    <div class="analysis-section-box">
      <div class="d-flex justify-content-between align-items-center mb-1">
        <b><i class="bi bi-megaphone"></i> ${escapeHTML(b.title || '')}</b>
        <span class="badge bg-primary">${escapeHTML(b.category || 'تحديثات')}</span>
      </div>
      <p class="mb-1" style="white-space:pre-wrap">${escapeHTML(b.message || '')}</p>
      <div class="tiny">${escapeHTML(formatDate(b.createdAt))}</div>
    </div>
  `).join('');
}

$('#broadcastForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!currentUser || currentRole !== 'admin') return;
  const category = $('#broadcastCategory')?.value || 'تحديثات';
  const title = ($('#broadcastTitle')?.value || '').trim();
  const message = ($('#broadcastMessage')?.value || '').trim();
  if (!title || !message) {
    toast('اكتب عنوان الإشعار ونصه أولاً');
    return;
  }

  const btn = $('#sendBroadcastBtn');
  setBusy(btn, true, 'جارٍ الإرسال...');
  try {
    await addDoc(collection(db, 'broadcastNotifications'), {
      category,
      title,
      message,
      sentBy: currentUser.uid,
      sentByEmail: currentUser.email || '',
      seenBy: [],
      createdAt: Date.now()
    });
    if ($('#broadcastTitle')) $('#broadcastTitle').value = '';
    if ($('#broadcastMessage')) $('#broadcastMessage').value = '';
    await loadHelpAndNotifications();
    renderAdminBroadcasts();
    toast('تم إرسال الإشعار للعملاء');
  } catch (err) {
    console.error('broadcast error:', err);
    toast('تعذر إرسال الإشعار: تحقق من قواعد broadcastNotifications في Firestore Rules');
  } finally {
    setBusy(btn, false);
  }
});

function renderAdminHelpRequests() {
  const container = $('#adminHelpRequestsList');
  if (currentRole !== 'admin' || !container) return;

  if (!helpRequests.length) {
    container.innerHTML = '<div class="empty"><i class="bi bi-inbox"></i> لا توجد رسائل مساعدة من العملاء حتى الآن.</div>';
    return;
  }

  container.innerHTML = helpRequests.map(reqItem => `
    <div class="analysis-section-box" data-help-id="${escapeHTML(reqItem.id)}">
      <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
        <div>
          <b><i class="bi bi-person"></i> ${escapeHTML(reqItem.userName || 'عميل')}</b>
          <span class="tiny">(${escapeHTML(reqItem.userEmail || '')})</span>
        </div>
        <span class="badge ${reqItem.status === 'answered' ? 'bg-success' : 'bg-warning text-dark'}">
          ${reqItem.status === 'answered' ? 'تم الرد' : 'بانتظار الرد'}
        </span>
      </div>
      <p class="mb-2" style="white-space:pre-wrap">${escapeHTML(reqItem.message || '')}</p>
      <div class="tiny mb-2">تاريخ الإرسال: ${escapeHTML(formatDate(reqItem.createdAt))}</div>
      <div class="d-flex gap-2 flex-wrap">
        <input type="text" class="form-control form-control-sm reply-input" placeholder="اكتب رد مدير النظام هنا..." value="${escapeHTML(reqItem.adminReply || '')}" style="max-width:420px;">
        <button type="button" class="btn btn-sm btn-primary send-reply-btn" data-reply-id="${escapeHTML(reqItem.id)}">
          <i class="bi bi-reply"></i> إرسال الرد
        </button>
      </div>
    </div>
  `).join('');

  $$('.send-reply-btn', container).forEach(btn => {
    btn.addEventListener('click', async () => {
      const cleanId = String(btn.dataset.replyId || '').trim();
      if (!cleanId) {
        toast('معرف الرسالة غير صالح');
        return;
      }

      const box = container.querySelector(`[data-help-id="${cleanId}"]`);
      const input = box?.querySelector('.reply-input');
      const replyText = (input?.value || '').trim();

      if (!replyText) {
        toast('اكتب نص الرد أولاً');
        return;
      }

      setBusy(btn, true, 'جارٍ الإرسال...');
      try {
        const idToken = await currentUser.getIdToken();
        const { resp, data } = await fetchJsonWithTimeout(
          `${API_BASE}/api/help-requests/${encodeURIComponent(cleanId)}/reply`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${idToken}`
            },
            body: JSON.stringify({ adminReply: replyText })
          },
          30000
        );
        if (!resp.ok) {
          throw new Error(data.error || 'فشل إرسال الرد من الخادم');
        }

        toast('تم إرسال الرد وسيظهر كإشعار للعميل');
        await loadHelpAndNotifications();
        renderAdminHelpRequests();
        renderAdminCountsBadges();
      } catch (e) {
        console.error('send-reply full error:', e?.code, e?.message, e);
        toast('تعذر إرسال الرد: ' + (e?.code || e?.message || 'تحقق من صلاحية الأدمن'));
      } finally {
        setBusy(btn, false);
      }
    });
  });
}

async function loadLawGuides() {
  try {
    const snap = await getDocs(collection(db, 'lawGuides'));
    const nextMap = {};
    snap.docs.forEach(d => {
      const data = d.data() || {};
      const key = `${data.country || ''}__${data.topic || ''}`;
      if (data.country && data.topic) {
        nextMap[key] = {
          title: data.title || buildDefaultLawEntry(data.country, data.topic).title,
          summary: data.summary || buildDefaultLawEntry(data.country, data.topic).summary
        };
      }
    });
    lawGuidesMap = nextMap;
  } catch (err) {
    console.warn('lawGuides load fallback:', err);
  }
  renderLawViewer();
}

function getActiveLawGuide() {
  const key = `${selectedLawCountry}__${selectedLawTopic}`;
  return lawGuidesMap[key] || buildDefaultLawEntry(selectedLawCountry, selectedLawTopic);
}

function renderLawViewer() {
  const viewer = $('#lawViewerBox');
  if (!viewer) return;
  const entry = getActiveLawGuide();

  viewer.innerHTML = `
    <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
      <div class="analysis-section-head mb-0">
        <span class="analysis-icon-badge"><i class="bi bi-book"></i></span>
        <span>${escapeHTML(entry.title)}</span>
      </div>
      <span class="badge bg-secondary">${escapeHTML(selectedLawCountry)} · ${escapeHTML(selectedLawTopic)}</span>
    </div>
    <p class="mb-3" style="white-space:pre-wrap">${escapeHTML(entry.summary)}</p>
    <div class="d-flex gap-2 flex-wrap">
      <button type="button" id="askLawInAdvisorBtn" class="btn btn-sm btn-primary">
        <i class="bi bi-chat-dots"></i> اسأل المستشار عن هذا النظام
      </button>
      <button type="button" id="analyzeWithLawCountryBtn" class="btn btn-sm btn-outline-soft">
        <i class="bi bi-file-earmark-search"></i> تحليل عقد وفق ${escapeHTML(selectedLawCountry)}
      </button>
    </div>
  `;

  $('#askLawInAdvisorBtn', viewer)?.addEventListener('click', () => {
    setPage('advisor');
    beginAdvisor();
    chooseCountry(selectedLawCountry);
  });

  $('#analyzeWithLawCountryBtn', viewer)?.addEventListener('click', () => {
    setPage('analyze');
    if ($('#country')) $('#country').value = selectedLawCountry;
    $('#contractText')?.focus();
  });

  if (currentRole === 'admin') {
    const titleInput = $('#lawTitleInput');
    const summaryInput = $('#lawSummaryInput');
    if (titleInput) titleInput.value = entry.title;
    if (summaryInput) summaryInput.value = entry.summary;
  }
}

$('#lawCountrySelect')?.addEventListener('change', e => {
  selectedLawCountry = e.target.value || 'السعودية';
  renderLawViewer();
});

$$('#lawTopicChips [data-law-topic]').forEach(btn => {
  btn.addEventListener('click', () => {
    selectedLawTopic = btn.dataset.lawTopic || 'نظام العمل';
    $$('#lawTopicChips [data-law-topic]').forEach(b => b.classList.toggle('active', b === btn));
    renderLawViewer();
  });
});

$('#saveLawGuideBtn')?.addEventListener('click', async () => {
  if (!currentUser || currentRole !== 'admin') return;
  const title = ($('#lawTitleInput')?.value || '').trim();
  const summary = ($('#lawSummaryInput')?.value || '').trim();
  if (!title || !summary) {
    toast('اكتب عنوان النظام والنقاط الأساسية أولاً');
    return;
  }

  const btn = $('#saveLawGuideBtn');
  setBusy(btn, true, 'جارٍ الحفظ...');
  const docId = encodeURIComponent(`${selectedLawCountry}__${selectedLawTopic}`);
  try {
    await setDoc(doc(db, 'lawGuides', docId), {
      country: selectedLawCountry,
      topic: selectedLawTopic,
      title,
      summary,
      updatedBy: currentUser.uid,
      updatedAt: Date.now()
    }, { merge: true });

    lawGuidesMap[`${selectedLawCountry}__${selectedLawTopic}`] = { title, summary };
    renderLawViewer();
    toast('تم حفظ تعديل النظام بنجاح');
  } catch (err) {
    console.error(err);
    toast('تعذر حفظ التعديل: ' + (err?.message || 'تحقق من صلاحيات Firestore'));
  } finally {
    setBusy(btn, false);
  }
});

async function loadHelpAndNotifications() {
  if (!currentUser) return;
  const helpRef = collection(db, 'helpRequests');

  try {
    const bcSnap = await getDocs(collection(db, 'broadcastNotifications'));
    broadcastNotices = bcSnap.docs
      .map(d => ({
        id: d.id,
        ...d.data(),
        createdAtMs: typeof d.data().createdAt === 'number' ? d.data().createdAt : 0
      }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    console.warn('broadcastNotifications load warning:', err);
  }

  if (currentRole === 'admin') {
    const snap = await getDocs(helpRef);
    helpRequests = snap.docs
      .map(d => ({
        id: d.id,
        ...d.data(),
        createdAtMs: typeof d.data().createdAt?.toMillis === 'function'
          ? d.data().createdAt.toMillis()
          : (typeof d.data().createdAt === 'number' ? d.data().createdAt : 0)
      }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    notifications = [];
  } else {
    const qUser = query(helpRef, where('ownerUid', '==', currentUser.uid));
    const snap = await getDocs(qUser);
    const mine = snap.docs
      .map(d => ({
        id: d.id,
        ...d.data(),
        createdAtMs: typeof d.data().createdAt?.toMillis === 'function'
          ? d.data().createdAt.toMillis()
          : (typeof d.data().createdAt === 'number' ? d.data().createdAt : 0)
      }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    notifications = mine.filter(r => r.status === 'answered' && r.adminReply);
  }

  renderNotificationsBadge();
  renderAdminCountsBadges();
  if ($('#statAdminHelp')) $('#statAdminHelp').textContent = helpRequests.length;
  if (currentPage === 'clients' && currentRole === 'admin') {
    if (activeClientsSection === 'help') renderAdminHelpRequests();
    if (activeClientsSection === 'broadcast') renderAdminBroadcasts();
  }
}

$('#helpBtn')?.addEventListener('click', () => {
  closeSidebar();
  if (currentRole === 'admin') return;
  $('#helpModal')?.classList.remove('d-none');
  $('#helpMessageInput')?.focus();
});

$('#closeHelpModal')?.addEventListener('click', () => $('#helpModal')?.classList.add('d-none'));
$('#cancelHelpModal')?.addEventListener('click', () => $('#helpModal')?.classList.add('d-none'));

$('#helpRequestForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!currentUser) return;
  const msg = ($('#helpMessageInput')?.value || '').trim();
  if (!msg) return;

  const btn = $('#sendHelpBtn');
  setBusy(btn, true, 'جارٍ الإرسال...');
  try {
    await addDoc(collection(db, 'helpRequests'), {
      ownerUid: currentUser.uid,
      userName: currentProfile?.name || currentUser.displayName || 'عميل',
      userEmail: currentUser.email || '',
      message: msg,
      status: 'pending',
      adminReply: null,
      notificationSeen: false,
      createdAt: Date.now(),
      repliedAt: null
    });
    if ($('#helpMessageInput')) $('#helpMessageInput').value = '';
    $('#helpModal')?.classList.add('d-none');
    toast('تم إرسال رسالتك إلى مدير النظام');
  } catch (err) {
    console.error(err);
    toast('تعذر إرسال طلب المساعدة');
  } finally {
    setBusy(btn, false);
  }
});

$('#notificationsBtn')?.addEventListener('click', () => {
  if (currentRole === 'admin') return;
  renderNotificationsModal();
  $('#notificationsModal')?.classList.remove('d-none');
});
$('#closeNotificationsModal')?.addEventListener('click', () => $('#notificationsModal')?.classList.add('d-none'));

$('#openTermsModalBtn')?.addEventListener('click', () => {
  $('#termsModal')?.classList.remove('d-none');
});
$('#closeTermsModal')?.addEventListener('click', () => {
  $('#termsModal')?.classList.add('d-none');
});
$('#acceptTermsModalBtn')?.addEventListener('click', () => {
  if ($('#acceptTermsCheck')) $('#acceptTermsCheck').checked = true;
  $('#termsModal')?.classList.add('d-none');
});

async function renderAll() {
  if (!currentUser) return;
  const contractRef = collection(db, 'contracts');
  const contractQuery = currentRole === 'admin'
    ? query(contractRef)
    : query(contractRef, where('ownerUid', '==', currentUser.uid));

  const snap = await getDocs(contractQuery);
  contracts = snap.docs.map(d => {
    const data = d.data();
    const createdAtMs = typeof data.createdAt?.toMillis === 'function'
      ? data.createdAt.toMillis()
      : (typeof data.createdAt === 'number' ? data.createdAt : Date.now());
    return { id: d.id, ...data, createdAtMs };
  });

  clients = [];
  if (currentRole === 'admin') {
    const usersSnap = await getDocs(collection(db, 'users'));
    clients = usersSnap.docs
      .map(d => ({ uid: d.id, ...d.data() }))
      .filter(u => u.role !== 'admin');
  }

  renderStats();
  renderRecent();
  renderContracts();
  renderClients();
  renderAdminCountsBadges();
  await loadHelpAndNotifications();
  await loadLawGuides();
}

async function deleteContract(id) {
  if (!confirm('هل تريد حذف سجل هذا العقد؟')) return;
  try {
    await deleteDoc(doc(db, 'contracts', id));
    if (activeAnalysisContext.contractId === id) {
      activeAnalysisContext.contractId = null;
      $('#analysisResult')?.classList.add('d-none');
    }
    await renderAll();
    toast('تم حذف سجل العقد');
  } catch (e) {
    console.error(e);
    toast('تعذر الحذف. تحقق من صلاحيات Firestore.');
  }
}

$('#profileInfoForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!currentUser) return;

  const newName = ($('#profileNameInput')?.value || '').trim();
  const newPhone = ($('#profilePhoneInput')?.value || '').trim();
  const newEmail = ($('#profileEmailInput')?.value || '').trim().toLowerCase();

  if (!newName || !newEmail) {
    toast('الاسم الكامل والبريد الإلكتروني مطلوبان');
    return;
  }

  const btn = $('#saveProfileInfoBtn');
  setBusy(btn, true, 'جارٍ الحفظ...');
  try {
    if (newEmail !== (currentUser.email || '').toLowerCase()) {
      await updateEmail(currentUser, newEmail);
    }
    if (newName !== (currentUser.displayName || '')) {
      await updateProfile(currentUser, { displayName: newName });
    }

    await setDoc(doc(db, 'users', currentUser.uid), {
      name: newName,
      phone: newPhone,
      email: newEmail,
      updatedAt: Date.now()
    }, { merge: true });

    currentProfile = { ...currentProfile, name: newName, phone: newPhone, email: newEmail };
    if ($('#userName')) $('#userName').textContent = newName;
    if ($('#userAvatar')) $('#userAvatar').textContent = newName.slice(0, 1);
    if ($('#topAvatar')) $('#topAvatar').textContent = newName.slice(0, 1);

    toast('تم تحديث بيانات الملف الشخصي بنجاح');
  } catch (err) {
    console.error(err);
    if (err?.code === 'auth/requires-recent-login') {
      toast('لتغيير البريد الإلكتروني، سجّل الخروج وأعد تسجيل الدخول ثم حاول مجدداً.');
    } else {
      toast('تعذر تحديث الملف الشخصي: ' + authError(err));
    }
  } finally {
    setBusy(btn, false);
  }
});

$('#profilePasswordForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!currentUser) return;

  const currentPass = $('#currentPasswordInput')?.value || '';
  const newPass = $('#newPasswordInput')?.value || '';
  const confirmPass = $('#confirmNewPasswordInput')?.value || '';

  if (newPass.length < 8) {
    toast('كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف');
    return;
  }
  if (newPass !== confirmPass) {
    toast('كلمتا المرور الجديدة غير متطابقتين');
    return;
  }

  const btn = $('#changePasswordBtn');
  setBusy(btn, true, 'جارٍ التحديث...');
  try {
    if (currentPass && currentUser.email) {
      const cred = EmailAuthProvider.credential(currentUser.email, currentPass);
      await reauthenticateWithCredential(currentUser, cred);
    }
    await updatePassword(currentUser, newPass);
    if ($('#currentPasswordInput')) $('#currentPasswordInput').value = '';
    if ($('#newPasswordInput')) $('#newPasswordInput').value = '';
    if ($('#confirmNewPasswordInput')) $('#confirmNewPasswordInput').value = '';
    toast('تم تحديث كلمة المرور بنجاح');
  } catch (err) {
    console.error(err);
    if (err?.code === 'auth/requires-recent-login') {
      toast('أدخل كلمة المرور الحالية أو أعد تسجيل الدخول ثم حاول مجدداً.');
    } else {
      toast('تعذر تحديث كلمة المرور: ' + authError(err));
    }
  } finally {
    setBusy(btn, false);
  }
});

$$('[data-auth]').forEach(button => {
  button.addEventListener('click', () => {
    $$('[data-auth]').forEach(b => b.classList.toggle('active', b === button));
    const loginBtn = $('#loginBtn');
    if (loginBtn) {
      loginBtn.innerHTML = button.dataset.auth === 'admin'
        ? '<i class="bi bi-shield-lock"></i> دخول مدير النظام <i class="bi bi-arrow-left"></i>'
        : '<i class="bi bi-box-arrow-in-left"></i> دخول العميل <i class="bi bi-arrow-left"></i>';
    }
  });
});

$('#showRegisterBtn')?.addEventListener('click', event => {
  event.preventDefault();
  showRegisterMode();
});

$('#backToLoginBtn')?.addEventListener('click', event => {
  event.preventDefault();
  showLoginMode();
});

$('#togglePassword')?.addEventListener('click', () => {
  const input = $('#password');
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
  const icon = $('#togglePassword i');
  if (icon) icon.className = input.type === 'password' ? 'bi bi-eye' : 'bi bi-eye-slash';
});

$('#forgotPasswordBtn')?.addEventListener('click', async () => {
  const emailInput = $('#email');
  const email = emailInput?.value.trim() || '';
  if (!email) {
    toast('اكتب بريدك الإلكتروني أولاً');
    emailInput?.focus();
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    toast('إذا كان البريد مسجلاً، ستصلك رسالة استعادة كلمة المرور.');
  } catch (e) {
    toast('تعذر إرسال رسالة الاستعادة: ' + authError(e));
  }
});

$('#registerForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('#registerName')?.value.trim() || '';
  const phone = $('#registerPhone')?.value.trim() || '';
  const email = ($('#registerEmail')?.value.trim() || '').toLowerCase();
  const password = $('#registerPassword')?.value || '';
  const confirmPassword = $('#registerConfirm')?.value || '';
  const acceptedTerms = Boolean($('#acceptTermsCheck')?.checked);

  if (!acceptedTerms) {
    toast('يرجى الموافقة على شروط وسياسة الخدمة وإخلاء المسؤولية');
    return;
  }
  if (password.length < 8) {
    toast('كلمة المرور يجب ألا تقل عن 8 أحرف');
    return;
  }
  if (password !== confirmPassword) {
    toast('كلمتا المرور غير متطابقتين');
    return;
  }

  const button = $('#registerBtn');
  setBusy(button, true, 'جارٍ إنشاء الحساب...');
  try {
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(credential.user, { displayName: name });
    await setDoc(doc(db, 'users', credential.user.uid), {
      uid: credential.user.uid,
      name,
      phone,
      email,
      role: 'client',
      acceptedTermsAt: Date.now(),
      createdAt: Date.now()
    });
    toast('تم إنشاء حسابك بنجاح');
  } catch (e) {
    console.error(e);
    toast(authError(e));
  } finally {
    setBusy(button, false);
  }
});

function authError(e) {
  const code = e?.code || '';
  if (code.includes('api-key-not-valid')) return 'مفتاح Firebase API Key غير صالح؛ ضع بيانات مشروعك الحقيقية في js/firebase.js.';
  if (code.includes('email-already-in-use')) return 'هذا البريد مسجل مسبقاً.';
  if (code.includes('weak-password')) return 'كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل.';
  if (code.includes('invalid-email')) return 'صيغة البريد الإلكتروني غير صحيحة.';
  if (code.includes('network-request-failed')) return 'تعذر الاتصال بالإنترنت.';
  if (code.includes('invalid-credential') || code.includes('user-not-found') || code.includes('wrong-password')) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  if (code.includes('too-many-requests')) return 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.';
  if (code.includes('user-disabled')) return 'هذا الحساب موقوف. تواصل مع مسؤول النظام.';
  if (code.includes('operation-not-allowed')) return 'فعّل تسجيل الدخول بالبريد وكلمة المرور في Firebase Authentication.';
  return e?.message || 'حدث خطأ غير متوقع.';
}

$('#loginForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const email = ($('#email')?.value.trim() || '').toLowerCase();
  const password = $('#password')?.value || '';
  const requestedRole = $('.auth-tabs button.active')?.dataset.auth || 'client';

  if (!email || !password) {
    toast('أدخل البريد الإلكتروني وكلمة المرور.');
    return;
  }

  const button = $('#loginBtn');
  setBusy(button, true, 'جارٍ التحقق...');
  try {
    const credential = await signInWithEmailAndPassword(auth, email, password);
    const token = await getIdTokenResult(credential.user, true);
    const isAdmin = token.claims.admin === true;

    if (requestedRole === 'admin' && !isAdmin) {
      await signOut(auth);
      throw new Error('هذا الحساب ليس مدير نظام. يجب منح صلاحية admin من الخادم أولاً.');
    }

    const profileSnap = await getDoc(doc(db, 'users', credential.user.uid));
    const profile = profileSnap.exists()
      ? profileSnap.data()
      : { name: credential.user.displayName || email.split('@')[0], email };

    enterApp(credential.user, profile, isAdmin ? 'admin' : 'client');
  } catch (e) {
    console.error(e);
    toast(authError(e));
  } finally {
    setBusy(button, false);
  }
});

$('#logoutBtn')?.addEventListener('click', async () => {
  try {
    await signOut(auth);
    pageHistory = [];
    selectedClientFilter = null;
    setAuthScreen();
    toast('تم تسجيل الخروج');
  } catch (e) {
    toast(e.message);
  }
});

onAuthStateChanged(auth, async user => {
  if (!user) {
    currentUser = null;
    pageHistory = [];
    selectedClientFilter = null;
    setAuthScreen();
    return;
  }
  try {
    const token = await getIdTokenResult(user, true);
    const isAdmin = token.claims.admin === true;
    const profileSnap = await getDoc(doc(db, 'users', user.uid));
    const profile = profileSnap.exists()
      ? profileSnap.data()
      : { name: user.displayName || user.email, email: user.email };
    enterApp(user, profile, isAdmin ? 'admin' : 'client');
  } catch (e) {
    console.error(e);
    toast('تعذر التحقق من الحساب أو تحميل بياناته.');
  }
});

const savedSidebarState = localStorage.getItem('sanadSidebarCollapsed') === 'true';
if (!isMobileLayout() && savedSidebarState) {
  $('.app-shell')?.classList.add('sidebar-collapsed');
  setVerticalSidebarOpen(false);
} else if (!isMobileLayout()) {
  setVerticalSidebarOpen(true);
} else {
  setVerticalSidebarOpen(false);
}

$('#menuBtn')?.addEventListener('click', e => {
  e.preventDefault();
  e.stopPropagation();
  toggleSidebarMenu();
});

$('#closeMenuBtn')?.addEventListener('click', e => {
  e.preventDefault();
  e.stopPropagation();
  closeSidebar();
});

$('#sidebarScrim')?.addEventListener('click', closeSidebar);

window.addEventListener('resize', () => {
  if (!isMobileLayout()) {
    $('#sidebar')?.classList.remove('open');
    $('#sidebarScrim')?.classList.remove('show');
    const isCollapsed = localStorage.getItem('sanadSidebarCollapsed') === 'true';
    if (isCollapsed) {
      $('.app-shell')?.classList.add('sidebar-collapsed');
      setVerticalSidebarOpen(false);
    } else {
      setVerticalSidebarOpen(true);
    }
  } else {
    $('.app-shell')?.classList.remove('sidebar-collapsed');
    const isOpen = $('#sidebar')?.classList.contains('open');
    setVerticalSidebarOpen(Boolean(isOpen));
  }
});

$$('[data-page]').forEach(b => b.addEventListener('click', () => setPage(b.dataset.page)));
$$('[data-go]').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.go === 'contracts') {
    selectedClientFilter = null;
    if ($('#riskFilter')) $('#riskFilter').value = 'all';
  }
  setPage(b.dataset.go);
}));

$('#themeBtn')?.addEventListener('click', () => {
  document.body.classList.toggle('dark');
  const dark = document.body.classList.contains('dark');
  localStorage.setItem('sanadTheme', dark ? 'dark' : 'light');
  const label = $('#themeBtn span');
  const icon = $('#themeBtn i');
  if (label) label.textContent = dark ? 'الوضع الفاتح' : 'الوضع الداكن';
  if (icon) icon.className = dark ? 'bi bi-sun' : 'bi bi-moon-stars';
});

if (localStorage.getItem('sanadTheme') === 'dark') {
  document.body.classList.add('dark');
  const label = $('#themeBtn span');
  const icon = $('#themeBtn i');
  if (label) label.textContent = 'الوضع الفاتح';
  if (icon) icon.className = 'bi bi-sun';
}

$('#langBtn')?.addEventListener('click', () => {
  toast('الترجمة الإنجليزية الكاملة لم تكتمل بعد؛ الواجهة الحالية عربية.');
});

$('#contractSearch')?.addEventListener('input', renderContracts);
$('#riskFilter')?.addEventListener('change', () => {
  if ($('#riskFilter')?.value === 'review' && !contracts.some(contractNeedsReview)) {
    toast('لا يوجد عقود تحتاج مراجعة');
    $('#riskFilter').value = 'all';
  }
  renderContracts();
});
$('#addClientBtn')?.addEventListener('click', () => {
  toast('إنشاء حساب العميل يتم من شاشة إنشاء الحساب بعد الموافقة على شروط الخدمة.');
});

function getContractScannerBox() {
  const analyzePage = $('#page-analyze');
  if (!analyzePage) return null;

  let box = $('#contractScannerBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'contractScannerBox';
    box.className = 'contract-scanner-box';
    box.innerHTML = `
      <div class="contract-scanner-header">
        <span id="scannerStatusText"><i class="bi bi-upc-scan"></i> الماسح الضوئي للعقد — جاهز للمسح</span>
        <span id="scannerFileBadge" class="badge bg-primary">SCANNER</span>
      </div>
      <div class="contract-scanner-viewport" id="scannerViewport">
        <div class="scanner-laser-line"></div>
        <div id="scannerContent">
          <div class="contract-scanner-placeholder">
            <i class="bi bi-file-earmark-medical"></i>
            <div>اختر ملف العقد أو صورته أو الصق النص ليتم مسحه واستخراج التحليل</div>
          </div>
        </div>
      </div>
    `;
  }

  const asideCol =
    analyzePage.querySelector('.analyze-aside') ||
    analyzePage.querySelector('.analyze-layout > :last-child');

  if (asideCol) {
    if (asideCol.firstElementChild !== box) {
      asideCol.prepend(box);
    }
  } else if (box.parentElement !== analyzePage) {
    analyzePage.prepend(box);
  }

  return box;
}

function updateContractScannerPreview(file, textValue = '') {
  const box = getContractScannerBox();
  const content = $('#scannerContent');
  const badge = $('#scannerFileBadge');
  const statusText = $('#scannerStatusText');
  if (!box || !content) return;

  box.classList.remove('d-none');

  if (!file && !textValue.trim()) {
    box.classList.remove('scanning');
    if (badge) badge.textContent = 'SCANNER';
    if (statusText) statusText.innerHTML = `<i class="bi bi-upc-scan"></i> الماسح الضوئي للعقد — جاهز للمسح`;
    content.innerHTML = `
      <div class="contract-scanner-placeholder">
        <i class="bi bi-file-earmark-medical"></i>
        <div>اختر ملف العقد أو صورته أو الصق النص ليتم مسحه واستخراج التحليل</div>
      </div>
    `;
    return;
  }

  if (file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (badge) badge.textContent = ext.toUpperCase() || 'FILE';
    if (statusText) statusText.innerHTML = `<i class="bi bi-file-earmark-check"></i> تم تحميل: ${escapeHTML(file.name)}`;

    if (file.type && file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = ev => {
        content.innerHTML = `<img src="${ev.target?.result || ''}" alt="معاينة العقد">`;
      };
      reader.readAsDataURL(file);
    } else {
      content.innerHTML = `
        <div class="contract-scanner-doc-card">
          <div><b><i class="bi bi-file-text"></i> ${escapeHTML(file.name)}</b></div>
          <div class="tiny mt-1">الحجم: ${(file.size / 1024 / 1024).toFixed(2)} MB — جاهز للاستخراج والتحليل</div>
        </div>
      `;
    }
  } else {
    if (badge) badge.textContent = 'نص العقد';
    if (statusText) statusText.innerHTML = `<i class="bi bi-text-paragraph"></i> نص عقد جاهز للمسح والتحليل`;
    content.innerHTML = `
      <div class="contract-scanner-doc-card">
        <div class="tiny">مقتطف من نص العقد:</div>
        <div class="mt-1">${escapeHTML(textValue.trim().slice(0, 220))}${textValue.trim().length > 220 ? '...' : ''}</div>
      </div>
    `;
  }
}

function setScannerActiveState(active, label = 'جارٍ مسح العقد واستخراج البنود...') {
  const box = getContractScannerBox();
  const statusText = $('#scannerStatusText');
  if (!box) return;

  updateContractScannerPreview(selectedFile, $('#contractText')?.value || '');
  box.classList.toggle('scanning', Boolean(active));
  if (statusText) {
    statusText.innerHTML = active
      ? `<i class="bi bi-upc-scan"></i> ${escapeHTML(label)}`
      : `<i class="bi bi-check2-circle text-success"></i> اكتمل المسح والتحليل`;
  }
}

function validateAndStoreFile(file) {
  if (!file) return false;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!ALLOWED_UPLOAD_EXTS.includes(ext)) {
    toast('الصيغ المدعومة: PDF وPNG وJPG وWEBP وTXT وDOC/DOCX');
    return false;
  }
  if (file.size > 12 * 1024 * 1024) {
    toast('الحد الأقصى لحجم الملف 12MB');
    return false;
  }

  selectedFile = file;
  const info = $('#fileInfo');
  if (info) {
    info.classList.remove('d-none');
    info.innerHTML = `<i class="bi bi-paperclip"></i> ${escapeHTML(file.name)} — ${(file.size / 1024 / 1024).toFixed(2)} MB <button type="button" id="removeFile" class="btn btn-sm p-0 ms-2"><i class="bi bi-x-circle"></i> إزالة</button>`;
    $('#removeFile', info)?.addEventListener('click', e => {
      e.stopPropagation();
      selectedFile = null;
      if ($('#contractFile')) $('#contractFile').value = '';
      info.classList.add('d-none');
      updateContractScannerPreview(null, $('#contractText')?.value || '');
    });
  }
  updateContractScannerPreview(file, $('#contractText')?.value || '');
  return true;
}

$('#browseFile')?.addEventListener('click', e => {
  e.stopPropagation();
  $('#contractFile')?.click();
});
$('#uploadZone')?.addEventListener('click', e => {
  if (e.target.id !== 'browseFile' && !e.target.closest('#removeFile')) $('#contractFile')?.click();
});
$('#uploadZone')?.addEventListener('dragover', e => {
  e.preventDefault();
  $('#uploadZone')?.classList.add('dragging');
});
$('#uploadZone')?.addEventListener('dragleave', () => $('#uploadZone')?.classList.remove('dragging'));
$('#uploadZone')?.addEventListener('drop', e => {
  e.preventDefault();
  $('#uploadZone')?.classList.remove('dragging');
  const file = e.dataTransfer.files?.[0];
  if (file) validateAndStoreFile(file);
});
$('#contractFile')?.addEventListener('change', e => {
  const file = e.target.files?.[0];
  if (file) validateAndStoreFile(file);
});
$('#contractText')?.addEventListener('input', e => {
  if (!selectedFile) {
    updateContractScannerPreview(null, e.target.value || '');
  }
});

function getAnalysisResultContainer() {
  const analyzePage = $('#page-analyze');
  if (!analyzePage) return null;
  let card = $('#analysisResult');
  if (!card) {
    card = document.createElement('div');
    card.id = 'analysisResult';
    card.className = 'content-card result-card d-none';
    analyzePage.appendChild(card);
  } else if (!analyzePage.contains(card)) {
    analyzePage.appendChild(card);
  }
  return card;
}

function renderAnalysis(result, name, country, type, contractId = null, savedAnswers = {}, meta = {}) {
  const card = getAnalysisResultContainer();
  if (!card) return;
  const report = result?.report || result || {};
  const riskPercentNum = parsePercentValue(report.riskPercent ?? report.risk_percent, 45);
  const level = resolveRiskLevelLabel(report.riskLevel ?? report.risk_level, riskPercentNum);
  const suitabilityPercentNum = parsePercentValue(report.suitabilityPercent ?? report.suitability_percent, 75);

  const summary = formatFieldText(report.summary ?? report.SUMMARY, 'لم يُرجع النموذج ملخصاً.');
  const obligations = formatFieldText(report.obligations ?? report.OBLIGATIONS);
  const dates = formatFieldText(report.dates ?? report.DATES);
  const risks = formatFieldText(report.risks ?? report.RISKS);
  const questions = Array.isArray(report.questions)
    ? report.questions.map(q => (typeof q === 'object' ? JSON.stringify(q) : String(q))).filter(Boolean)
    : [];

  const isSaved = Boolean(contractId || meta.saved);
  const startDateVal = meta.startDate ?? $('#contractStartDate')?.value ?? '';
  const endDateVal = meta.endDate ?? $('#contractEndDate')?.value ?? '';
  const alertEnabledVal = Boolean(meta.alertEnabled);

  const normalizedReport = {
    ...report,
    riskPercent: riskPercentNum,
    riskLevel: level,
    suitabilityPercent: suitabilityPercentNum
  };

  activeAnalysisContext = {
    contractId,
    name,
    country,
    type,
    startDate: startDateVal,
    endDate: endDateVal,
    alertEnabled: alertEnabledVal,
    report: normalizedReport,
    answers: { ...savedAnswers }
  };

  const plainText = [
    `العقد: ${name} (${country} - ${type})`,
    `مؤشر المخاطر: ${riskPercentNum}% | التصنيف: ${level} | اكتمال المعلومات: ${suitabilityPercentNum}%`,
    `الملخص: ${summary}`,
    `الحقوق والالتزامات: ${obligations}`,
    `التواريخ: ${dates}`,
    `البنود والمخاطر: ${risks}`,
    questions.length ? `أسئلة مقترحة: ${questions.join(' - ')}` : ''
  ].filter(Boolean).join('\n\n');

  card.classList.remove('d-none');
  card.innerHTML = `
    <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
      <div>
        <h5 class="mb-1"><i class="bi bi-clipboard-data"></i> نتيجة تحليل: ${escapeHTML(name)}</h5>
        <p class="tiny mb-0"><i class="bi bi-geo-alt"></i> ${escapeHTML(country)} · ${escapeHTML(type)}</p>
      </div>
      <button type="button" id="copyReportBtn" class="btn btn-outline-soft"><i class="bi bi-clipboard"></i> نسخ التقرير</button>
    </div>

    <div class="analysis-section-box mt-3">
      <div class="analysis-section-head">
        <span class="analysis-icon-badge"><i class="bi bi-bookmark-check"></i></span>
        <span>حفظ العقد وتنبيه المدة</span>
      </div>
      <p class="tiny mb-3">اختر حفظ العقد في «العقود المحفوظة» أو عدم حفظه، وحدد تاريخ البداية والانتهاء لتفعيل التنبيه قبل 3 أيام وعند الانتهاء.</p>
      <div class="row g-3">
        <div class="col-md-4">
          <label class="form-label" for="resultStartDate">تاريخ البداية</label>
          <input type="date" id="resultStartDate" class="form-control form-control-sm" value="${escapeHTML(startDateVal)}">
        </div>
        <div class="col-md-4">
          <label class="form-label" for="resultEndDate">تاريخ الانتهاء</label>
          <input type="date" id="resultEndDate" class="form-control form-control-sm" value="${escapeHTML(endDateVal)}">
        </div>
        <div class="col-md-4 d-flex align-items-end">
          <button type="button" id="toggleAlertInResultBtn" class="btn btn-sm w-100 ${alertEnabledVal ? 'btn-success' : 'btn-outline-soft'}">
            <i class="bi bi-bell${alertEnabledVal ? '-fill' : ''}"></i> ${alertEnabledVal ? 'التنبيه مفعّل' : 'تفعيل التنبيه'}
          </button>
        </div>
      </div>
      <div class="d-flex gap-2 flex-wrap mt-3">
        <button type="button" id="saveContractChoiceBtn" class="btn btn-sm btn-primary">
          <i class="bi bi-bookmark-plus"></i> ${isSaved ? 'تحديث حفظ العقد' : 'حفظ العقد'}
        </button>
        <button type="button" id="skipSaveContractBtn" class="btn btn-sm btn-outline-soft">
          <i class="bi bi-x-circle"></i> عدم حفظ العقد
        </button>
      </div>
    </div>

    <div class="stats-grid mt-3 mb-3">
      <article class="stat-card">
        <div class="stat-top"><span>مؤشر المخاطر</span><div class="stat-icon amber"><i class="bi bi-speedometer2"></i></div></div>
        <strong>${escapeHTML(formatRiskMetric(riskPercentNum))}</strong>
        <div class="progress mt-2" style="height:7px;">
          <div class="progress-bar ${level === 'مرتفع' ? 'bg-danger' : level === 'متوسط' ? 'bg-warning' : 'bg-success'}" style="width:${riskPercentNum}%"></div>
        </div>
      </article>
      <article class="stat-card">
        <div class="stat-top"><span>التصنيف</span><div class="stat-icon purple"><i class="bi bi-shield-exclamation"></i></div></div>
        <strong>${escapeHTML(level)}</strong>
      </article>
      <article class="stat-card">
        <div class="stat-top"><span>اكتمال المعلومات</span><div class="stat-icon teal"><i class="bi bi-check2-circle"></i></div></div>
        <strong>${escapeHTML(formatRiskMetric(suitabilityPercentNum))}</strong>
        <div class="progress mt-2" style="height:7px;">
          <div class="progress-bar bg-info" style="width:${suitabilityPercentNum}%"></div>
        </div>
      </article>
    </div>

    <div class="analysis-section-box">
      <div class="analysis-section-head">
        <span class="analysis-icon-badge"><i class="bi bi-card-text"></i></span>
        <span>الملخص</span>
      </div>
      <p class="mb-0" style="white-space:pre-wrap">${escapeHTML(summary)}</p>
    </div>

    <div class="analysis-section-box">
      <div class="analysis-section-head">
        <span class="analysis-icon-badge"><i class="bi bi-list-check"></i></span>
        <span>الحقوق والالتزامات</span>
      </div>
      <p class="mb-0" style="white-space:pre-wrap">${escapeHTML(obligations)}</p>
    </div>

    <div class="analysis-section-box">
      <div class="analysis-section-head">
        <span class="analysis-icon-badge"><i class="bi bi-calendar-event"></i></span>
        <span>التواريخ</span>
      </div>
      <p class="mb-0" style="white-space:pre-wrap">${escapeHTML(dates)}</p>
    </div>

    <div class="analysis-section-box">
      <div class="analysis-section-head">
        <span class="analysis-icon-badge"><i class="bi bi-exclamation-triangle"></i></span>
        <span>البنود والمخاطر</span>
      </div>
      <p class="mb-0" style="white-space:pre-wrap">${escapeHTML(risks)}</p>
    </div>

    ${questions.length ? `
      <div class="analysis-section-box">
        <div class="analysis-section-head">
          <span class="analysis-icon-badge"><i class="bi bi-patch-question"></i></span>
          <span>أسئلة مقترحة قبل التوقيع</span>
        </div>
        <p class="tiny mb-3">اختر (صح) أو (خطأ) لكل سؤال ثم اضغط تحديث التحليل لإعادة تقييم التقرير.</p>
        <div id="suggestedQuestionsList">
          ${questions.map((q, idx) => {
            const ans = activeAnalysisContext.answers[idx];
            return `
              <div class="question-tf-item" data-q-index="${idx}">
                <div class="flex-grow-1">
                  <i class="bi bi-question-circle-fill ms-1"></i>
                  <span>${escapeHTML(q)}</span>
                </div>
                <div class="btn-group tf-btn-group" role="group">
                  <button type="button" class="btn btn-sm btn-outline-success ${ans === true ? 'active-true' : ''}" data-tf="true" data-q-index="${idx}">
                    <i class="bi bi-check-lg"></i> صح
                  </button>
                  <button type="button" class="btn btn-sm btn-outline-danger ${ans === false ? 'active-false' : ''}" data-tf="false" data-q-index="${idx}">
                    <i class="bi bi-x-lg"></i> خطأ
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        <button type="button" id="reanalyzeBtn" class="btn btn-primary mt-2">
          <i class="bi bi-arrow-repeat"></i> تحديث التحليل
        </button>
      </div>
    ` : ''}

    <div class="notice-card mt-3">
      <i class="bi bi-info-circle"></i>
      <p>النتيجة مساعدة أولية وليست استشارة قانونية ملزمة. راجع النص النظامي الرسمي ومحامياً مختصاً قبل اتخاذ قرار.</p>
    </div>
  `;

  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  $('#toggleAlertInResultBtn', card)?.addEventListener('click', async () => {
    const endInputVal = ($('#resultEndDate', card)?.value || '').trim();
    if (!endInputVal) {
      toast('حدد تاريخ الانتهاء أولاً لتفعيل التنبيه');
      return;
    }
    activeAnalysisContext.startDate = ($('#resultStartDate', card)?.value || '').trim();
    activeAnalysisContext.endDate = endInputVal;
    activeAnalysisContext.alertEnabled = !activeAnalysisContext.alertEnabled;

    const btn = $('#toggleAlertInResultBtn', card);
    btn.className = `btn btn-sm w-100 ${activeAnalysisContext.alertEnabled ? 'btn-success' : 'btn-outline-soft'}`;
    btn.innerHTML = `<i class="bi bi-bell${activeAnalysisContext.alertEnabled ? '-fill' : ''}"></i> ${activeAnalysisContext.alertEnabled ? 'التنبيه مفعّل' : 'تفعيل التنبيه'}`;

    if (activeAnalysisContext.contractId) {
      await fsUpdateDoc(doc(db, 'contracts', activeAnalysisContext.contractId), {
        startDate: activeAnalysisContext.startDate,
        endDate: activeAnalysisContext.endDate,
        alertEnabled: activeAnalysisContext.alertEnabled
      });
      await renderAll();
    }
    toast(activeAnalysisContext.alertEnabled ? 'تم تفعيل التنبيه' : 'تم إيقاف التنبيه');
  });

  $('#saveContractChoiceBtn', card)?.addEventListener('click', async () => {
    if (!currentUser) return;
    const startVal = ($('#resultStartDate', card)?.value || '').trim();
    const endVal = ($('#resultEndDate', card)?.value || '').trim();
    const btn = $('#saveContractChoiceBtn', card);
    setBusy(btn, true, 'جارٍ الحفظ...');

    try {
      const payload = {
        name: activeAnalysisContext.name,
        country: activeAnalysisContext.country,
        type: activeAnalysisContext.type,
        startDate: startVal,
        endDate: endVal,
        alertEnabled: Boolean(activeAnalysisContext.alertEnabled && endVal),
        ownerUid: currentUser.uid,
        ownerEmail: currentUser.email,
        status: 'مكتمل',
        riskLevel: level,
        riskPercent: riskPercentNum,
        needsReview: level === 'مرتفع',
        report: activeAnalysisContext.report,
        questionAnswers: activeAnalysisContext.answers
      };

      if (activeAnalysisContext.contractId) {
        await fsUpdateDoc(doc(db, 'contracts', activeAnalysisContext.contractId), payload);
      } else {
        const refDoc = await addDoc(collection(db, 'contracts'), {
          ...payload,
          fileName: pendingDraftContract?.fileName || '',
          createdAt: Date.now()
        });
        activeAnalysisContext.contractId = refDoc.id;
        pendingDraftContract = null;
      }

      await renderAll();
      toast('تم حفظ العقد في العقود المحفوظة');
    } catch (err) {
      console.error(err);
      toast('تعذر حفظ العقد');
    } finally {
      setBusy(btn, false);
    }
  });

  $('#skipSaveContractBtn', card)?.addEventListener('click', async () => {
    if (activeAnalysisContext.contractId) {
      await deleteDoc(doc(db, 'contracts', activeAnalysisContext.contractId));
      activeAnalysisContext.contractId = null;
      await renderAll();
    }
    pendingDraftContract = null;
    card.classList.add('d-none');
    toast('لم يتم حفظ العقد');
  });

  $('#copyReportBtn', card)?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(plainText);
      toast('تم نسخ التقرير إلى الحافظة');
    } catch {
      toast('تعذر النسخ تلقائياً');
    }
  });

  $$('[data-tf]', card).forEach(btn => {
    btn.addEventListener('click', () => {
      const qIndex = Number(btn.dataset.qIndex);
      const val = btn.dataset.tf === 'true';
      activeAnalysisContext.answers[qIndex] = val;

      const row = card.querySelector(`.question-tf-item[data-q-index="${qIndex}"]`);
      const trueBtn = row?.querySelector('[data-tf="true"]');
      const falseBtn = row?.querySelector('[data-tf="false"]');
      trueBtn?.classList.toggle('active-true', val === true);
      falseBtn?.classList.toggle('active-false', val === false);
    });
  });

  $('#reanalyzeBtn', card)?.addEventListener('click', async () => {
    if (!currentUser) {
      toast('سجّل الدخول أولاً');
      return;
    }
    const answeredEntries = questions
      .map((question, idx) => ({
        question,
        answer: activeAnalysisContext.answers[idx]
      }))
      .filter(item => item.answer === true || item.answer === false);

    if (!answeredEntries.length) {
      toast('اختر صح أو خطأ على سؤال واحد على الأقل أولاً');
      return;
    }

    const reBtn = $('#reanalyzeBtn', card);
    setBusy(reBtn, true, 'جارٍ تحديث التحليل...');
    try {
      const token = await currentUser.getIdToken();
      const { resp, data } = await fetchJsonWithTimeout(
        `${API_BASE}/api/reanalyze-contract`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            country: activeAnalysisContext.country,
            type: activeAnalysisContext.type,
            name: activeAnalysisContext.name,
            previousReport: {
              riskPercent: activeAnalysisContext.report?.riskPercent ?? null,
              riskLevel: activeAnalysisContext.report?.riskLevel ?? 'متوسط',
              suitabilityPercent: activeAnalysisContext.report?.suitabilityPercent ?? null,
              summary: formatFieldText(activeAnalysisContext.report?.summary, '').slice(0, 1200),
              obligations: formatFieldText(activeAnalysisContext.report?.obligations, '').slice(0, 1200),
              dates: formatFieldText(activeAnalysisContext.report?.dates, '').slice(0, 800),
              risks: formatFieldText(activeAnalysisContext.report?.risks, '').slice(0, 1200)
            },
            answers: answeredEntries
          })
        },
        80000
      );
      if (!resp.ok) {
        throw new Error(data.error || 'فشل تحديث التحليل');
      }

      const updatedReport = data.report || activeAnalysisContext.report;
      const newPct = parsePercentValue(updatedReport.riskPercent ?? updatedReport.risk_percent, riskPercentNum);
      const newRiskLevel = resolveRiskLevelLabel(updatedReport.riskLevel ?? updatedReport.risk_level, newPct);

      if (activeAnalysisContext.contractId) {
        await fsUpdateDoc(doc(db, 'contracts', activeAnalysisContext.contractId), {
          report: { ...updatedReport, riskPercent: newPct, riskLevel: newRiskLevel },
          riskLevel: newRiskLevel,
          riskPercent: newPct,
          needsReview: newRiskLevel === 'مرتفع',
          questionAnswers: activeAnalysisContext.answers
        });
        await renderAll();
      }

      renderAnalysis(
        { report: { ...updatedReport, riskPercent: newPct, riskLevel: newRiskLevel } },
        activeAnalysisContext.name,
        activeAnalysisContext.country,
        activeAnalysisContext.type,
        activeAnalysisContext.contractId,
        activeAnalysisContext.answers,
        {
          saved: Boolean(activeAnalysisContext.contractId),
          startDate: activeAnalysisContext.startDate,
          endDate: activeAnalysisContext.endDate,
          alertEnabled: activeAnalysisContext.alertEnabled
        }
      );
      toast('تم تحديث التحليل بناءً على إجاباتك');
    } catch (err) {
      console.error(err);
      toast('تعذر تحديث التحليل: ' + err.message);
    } finally {
      setBusy(reBtn, false);
    }
  });
}

$('#analysisForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentUser) {
    toast('سجّل الدخول أولاً');
    return;
  }

  const country = $('#country')?.value || '';
  const type = $('#contractType')?.value || '';
  const text = $('#contractText')?.value.trim() || '';
  const startDate = $('#contractStartDate')?.value || '';
  const endDate = $('#contractEndDate')?.value || '';

  if (!country || !type) {
    toast('اختر الدولة ونوع العقد');
    return;
  }
  if (!text && !selectedFile) {
    toast('الصق نص العقد أو اختر ملفاً أو صورة');
    return;
  }
  if (!$('#privacyCheck')?.checked) {
    toast('يرجى الموافقة على إقرار مشاركة المستند');
    return;
  }

  const name = ($('#contractName')?.value.trim() || '') || selectedFile?.name || `${type} جديد`;
  const button = $('#analyzeBtn');
  setBusy(button, true, 'جارٍ مسح وتحليل العقد...');
  setScannerActiveState(true, 'جارٍ مسح العقد واستخراج التحليل...');

  try {
    const result = await analyzeContract({ country, type, name, text, file: selectedFile });
    const report = result?.report || result || {};
    pendingDraftContract = {
      name,
      country,
      type,
      startDate,
      endDate,
      fileName: selectedFile?.name || '',
      report
    };

    renderAnalysis(result, name, country, type, null, {}, {
      saved: false,
      startDate,
      endDate,
      alertEnabled: false
    });
    toast('اكتمل المسح والتحليل — اختر حفظ العقد أو عدم حفظه');
  } catch (e) {
    console.error(e);
    const msg = String(e?.message || 'حدث خطأ أثناء التحليل');
    toast(msg.includes('الحد المؤقت') ? msg : 'تعذر التحليل: ' + msg);
  } finally {
    setScannerActiveState(false);
    setBusy(button, false);
  }
});

function appendMessage(text, who = 'assistant') {
  const box = $('#chatMessages');
  if (!box) return;
  const node = document.createElement('div');
  node.className = `message ${who}`;
  node.innerHTML = `
    <div class="message-avatar"><i class="bi ${who === 'assistant' ? 'bi-shield-check' : 'bi-person'}"></i></div>
    <div class="message-body">${who === 'assistant' ? '<b><i class="bi bi-shield-check"></i> مستشار سند</b>' : ''}<p>${escapeHTML(text)}</p></div>
  `;
  box.appendChild(node);
  box.scrollTop = box.scrollHeight;
}

function addChoices(items, callback) {
  const box = $('#chatMessages');
  if (!box) return;
  const node = document.createElement('div');
  node.className = 'message assistant';
  node.innerHTML = `
    <div class="message-avatar"><i class="bi bi-shield-check"></i></div>
    <div class="message-body">
      <b><i class="bi bi-list-ul"></i> اختر إجابة</b>
      <div class="choice-list">${items.map(item => `<button type="button" data-choice="${escapeHTML(item)}"><i class="bi bi-check2"></i> ${escapeHTML(item)}</button>`).join('')}</div>
    </div>
  `;
  box.appendChild(node);
  $$('[data-choice]', node).forEach(btn => btn.addEventListener('click', () => callback(btn.dataset.choice)));
  box.scrollTop = box.scrollHeight;
}

function beginAdvisor() {
  chatState = { country: '', topic: '', role: '' };
  const box = $('#chatMessages');
  if (!box) return;
  box.innerHTML = '<div class="chat-date">بداية المحادثة</div>';
  appendMessage('مرحباً بك في سند. اختر الدولة التي يتعلق بها استفسارك.');
  addChoices(countries, chooseCountry);
}

function chooseCountry(value) {
  chatState.country = value;
  appendMessage(value, 'user');
  appendMessage('ما نوع الموضوع؟');
  addChoices([
    'عمل وحقوق وظيفية',
    'إيجار عقار',
    'بيع وشراء',
    'خدمات أو مقاولة',
    'شراكة أو شركة',
    'مطالبة مالية أو دين',
    'موضوع قانوني آخر'
  ], chooseTopic);
}

function chooseTopic(value) {
  chatState.topic = value;
  appendMessage(value, 'user');
  appendMessage('ما صفتك في الموضوع؟');
  addChoices([
    'فرد / موظف / مستأجر',
    'صاحب عمل / مؤجر / شركة',
    'طرف آخر أو ممثل',
    'لست متأكداً'
  ], chooseRole);
}

function chooseRole(value) {
  chatState.role = value;
  appendMessage(value, 'user');
  appendMessage('اكتب سؤالك القانوني بالتفصيل دون ذكر بيانات شخصية أو أرقام هوية أو حسابات.');
  $('#chatInput')?.focus();
}

function isLegalQuestion(text) {
  return /(قانون|نظام|عقد|محكم|دعوى|قضية|شكوى|عمل|موظف|راتب|أجر|إجاز|فصل|استقال|إيجار|مؤجر|مستأجر|بيع|شراء|تعويض|غرام|التزام|حقوق|حق|دين|مطالب|شركة|تجاري|مقاول|فسخ|إنهاء|توقيع|شرط|بند|ترخيص|إقامة|تأمينات|مكافأة|محامي|استشارة)/i.test(text);
}

$('#chatForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#chatInput');
  const question = input?.value.trim() || '';
  if (!question) return;

  if (!chatState.country || !chatState.topic || !chatState.role) {
    toast('أكمل اختيار الدولة والموضوع والصفة أولاً');
    return;
  }

  if (!isLegalQuestion(question)) {
    appendMessage(question, 'user');
    if (input) input.value = '';
    appendMessage('أستطيع المساعدة في العقود والحقوق والالتزامات والإجراءات القانونية فقط.');
    return;
  }

  if (input) input.value = '';
  appendMessage(question, 'user');

  const sendButton = $('#chatForm button[type="submit"]');
  setBusy(sendButton, true, '...');
  try {
    const result = await askLegalAdvisor({
      country: chatState.country,
      topic: chatState.topic,
      role: chatState.role,
      question
    });
    appendMessage(result?.answer || 'لم يصل رد من المستشار.');
  } catch (e) {
    console.error(e);
    appendMessage('تعذر الوصول إلى المستشار حالياً: ' + e.message);
  } finally {
    setBusy(sendButton, false);
  }
});

$('#chatInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#chatForm')?.requestSubmit();
  }
});

$('#resetChatBtn')?.addEventListener('click', beginAdvisor);

$$('[data-law-country]').forEach(btn => {
  btn.addEventListener('click', () => {
    setPage('advisor');
    beginAdvisor();
    chooseCountry(btn.dataset.lawCountry);
  });
});

syncAnalyzeNavVisibility();
updateBackButtonsState();
renderStats();
getContractScannerBox();
renderLawViewer();
beginAdvisor();