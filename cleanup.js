#!/usr/bin/env node
'use strict';
/*
 * تنظيف Firebase تلقائياً (من GitHub Actions، أو يدوياً: node cleanup/cleanup.js)
 *
 *  - أكواد النقل  /BadBoyKick/transfers : تُحذف كلها كل خميس 11:59 مساءً بتوقيت مصر (WIPE_TRANSFERS=1)،
 *    مهما كان عمرها، استُخدمت أم لم تُستخدم.
 *  - أكواد الاشتراك /BadBoyKick/codes   : تُفحص يومياً وتُحذف بعد انتهائها بـ CODES_GRACE_DAYS (افتراضي 3).
 *    الكود المنتهي = وقت التفعيل + المدة. الأكواد التي لم تُفعَّل بعد لا تُمَسّ أبداً.
 *
 * المتغيرات (GitHub Secrets):  FIREBASE_API_KEY ، FB_ADMIN_EMAIL ، FB_ADMIN_PASSWORD
 * اختيارية: FIREBASE_DB_URL ، CODES_GRACE_DAYS ، WIPE_TRANSFERS=1 ، DRY_RUN=1 (معاينة بدون حذف)
 */
const API_KEY = process.env.FIREBASE_API_KEY || '';
const EMAIL = process.env.FB_ADMIN_EMAIL || '';
const PASS = process.env.FB_ADMIN_PASSWORD || '';
const DB = (process.env.FIREBASE_DB_URL || 'https://ur-points-default-rtdb.europe-west1.firebasedatabase.app').replace(/\/+$/, '');
const AUTH_URL = process.env.FB_AUTH_URL || 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
const DAY = 86400000;

function num(v, d) { const n = Number(v); return (v !== undefined && v !== '' && isFinite(n) && n >= 0) ? n : d; }
const GRACE = num(process.env.CODES_GRACE_DAYS, 3) * DAY;
const WIPE = process.env.WIPE_TRANSFERS === '1';
const DRY = process.env.DRY_RUN === '1';

let TOKEN = '';

async function signIn() {
  if (!API_KEY || !EMAIL || !PASS) throw new Error('ناقص: FIREBASE_API_KEY / FB_ADMIN_EMAIL / FB_ADMIN_PASSWORD');
  const r = await fetch(AUTH_URL + '?key=' + encodeURIComponent(API_KEY), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASS, returnSecureToken: true })
  });
  if (!r.ok) throw new Error('فشل تسجيل الدخول (HTTP ' + r.status + ') — راجع الإيميل وكلمة السر');
  TOKEN = (await r.json()).idToken;
  if (!TOKEN) throw new Error('لم يصل توكن');
}

async function api(method, path, qs, body) {
  const url = DB + path + '.json?' + (qs ? qs + '&' : '') + 'auth=' + encodeURIComponent(TOKEN);
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(method + ' ' + path + ' → HTTP ' + r.status);
  return r.json();
}

async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async function () {
    while (i < items.length) { const k = items[i++]; out.push(await fn(k)); }
  }));
  return out;
}

async function deleteKeys(path, keys) {
  for (let i = 0; i < keys.length; i += 200) {
    const patch = {};
    keys.slice(i, i + 200).forEach(function (k) { patch[k] = null; });   /* null = حذف */
    await api('PATCH', path, '', patch);
  }
}

(async function main() {
  await signIn();
  const now = Date.now();
  console.log((DRY ? '[معاينة] ' : '') + 'بدء التنظيف — حذف كل أكواد النقل: ' + (WIPE ? 'نعم' : 'لا (يوم الخميس فقط)') + '، مهلة الاشتراك ' + GRACE / DAY + ' يوم');

  const tKeys = WIPE ? Object.keys((await api('GET', '/BadBoyKick/transfers', 'shallow=true')) || {}) : [];

  const cKeys = Object.keys((await api('GET', '/BadBoyKick/codes', 'shallow=true')) || {});
  const cOld = (await pool(cKeys, 8, async function (k) {
    const r = await api('GET', '/BadBoyKick/codes/' + k);
    if (!r) return null;
    const act = Number(r.activatedAt) || 0, dur = Number(r.durationSec) || 0;
    return (act > 0 && dur > 0 && now - (act + dur * 1000) > GRACE) ? k : null;
  })).filter(Boolean);

  if (WIPE) console.log('أكواد النقل: سيتم حذف الكل (' + tKeys.length + ')');
  console.log('أكواد الاشتراك: ' + cOld.length + ' منتهية من ' + cKeys.length);
  if (DRY) { console.log('معاينة فقط — لم يُحذف شيء.'); return; }
  if (tKeys.length) await deleteKeys('/BadBoyKick/transfers', tKeys);
  if (cOld.length) await deleteKeys('/BadBoyKick/codes', cOld);
  console.log('تم الحذف.');
})().catch(function (e) { console.error('خطأ: ' + e.message); process.exit(1); });
