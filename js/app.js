import { CONFIG } from './config.js';
import { createApi } from './data/index.js';
import { STATUS, PRESENCE, MIN_PASSWORD, checkAssignment, checkAssignmentDelete } from './data/rules.js';
import { esc, fmtDate, todayISO, initials, uid } from './util.js';
import * as AV from './avatar.js';
import { morph } from './morph.js';

// Grafica e movimento: kit/kit.js (window.KIT), caricato prima di questo file.
const KIT = window.KIT;
const { words, bars, segs } = KIT;
const api = createApi();
const state = { me: null, users: [], roles: [], events: [], assignments: [], away: [], stamp: '', full: false, calMonth: '', calDay: '' };
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#app');

// avatar della persona (o le iniziali se non l'ha ancora creato)
function avatar(u, cls = '') {
  if (u && u.avatar) return `<span class="pc-av has ${cls}">${AV.svg(u.avatar)}</span>`;
  return `<span class="pc-av ${cls}">${esc(initials(u?.name || '?'))}</span>`;
}
function paintMe() {
  const el = $('#me-ini');
  if (!el || !state.me) return;
  el.className = state.me.avatar ? 'pc-me-av' : '';
  el.innerHTML = state.me.avatar ? AV.svg(state.me.avatar) : esc(initials(state.me.name));
  const nm = $('#me-name');
  if (nm) nm.innerHTML = `<b>${esc(state.me.name)}</b><small>${state.me.isAdmin ? 'Amministratore' : 'Il mio profilo'}</small>`;
}

/* ---------- Avvio ----------
   Apertura istantanea: l'app mostra subito gli ultimi dati salvati sul telefono e intanto
   li aggiorna dal foglio Google in sottofondo. */

const CACHE_KEY = 'presenze.cache.v2';
const QUEUE_KEY = 'presenze.queue.v2';
const BIG_KEY = 'presenze.big';
const DATA_KEYS = ['users', 'roles', 'events', 'assignments', 'away'];

function saveCache() {
  if (!state.me) return;
  try {
    const data = { me: state.me, at: Date.now(), stamp: state.stamp, full: state.full };
    DATA_KEYS.forEach((k) => { data[k] = state[k]; });
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch { /* memoria piena: si va avanti senza */ }
}
// dati dal foglio o dalla memoria del telefono: si scartano le righe incomplete,
// così una cella vuota o sbagliata nel foglio non blocca l'app
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function clean(data) {
  const arr = (x) => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object' && y.id) : []);
  const out = {};
  out.users = arr(data.users).map((u) => ({ ...u, name: String(u.name || u.username || '?'), roleIds: Array.isArray(u.roleIds) ? u.roleIds : [] }));
  out.roles = arr(data.roles).map((r) => ({ ...r, name: String(r.name || 'Ruolo'), color: /^#[0-9a-f]{3,8}$/i.test(r.color || '') ? r.color : '#14917f' }));
  out.events = arr(data.events).filter((e) => DATE_RE.test(e.date || '')).map((e) => ({ ...e, title: String(e.title || 'Servizio'), time: String(e.time || ''), needs: e.needs && typeof e.needs === 'object' ? e.needs : {} }));
  out.assignments = arr(data.assignments).filter((a) => a.eventId && a.roleId);
  out.away = arr(data.away).filter((a) => DATE_RE.test(a.from || '') && DATE_RE.test(a.to || ''));
  return out;
}

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
const clearCache = () => { localStorage.removeItem(CACHE_KEY); localStorage.removeItem('presenze.cache.v1'); };

async function start() {
  document.documentElement.classList.toggle('pc-big', localStorage.getItem(BIG_KEY) === '1');
  // subito, prima dello splash: il service worker si registra all'evento «load» della pagina
  KIT.pwa({ name: 'Presenze', icon: 'icone/icona-192.png' });
  KIT.spotlight();
  // niente zoom con due dita, ma i pulsanti rispondono anche ai tocchi veloci
  KIT.noZoom('.it2, [data-zoom], button, select, [data-act], [data-go], [data-opt], [data-step], label');
  const cached = readJSON(CACHE_KEY, null);
  await api.init().catch(() => {});
  if (cached?.me) {
    // dati salvati: si apre subito, poi si aggiornano
    const c = clean(cached);
    DATA_KEYS.forEach((k) => { state[k] = c[k]; });
    touchData();
    state.me = cached.me;
    state.stamp = cached.stamp || '';
    state.full = !!cached.full;
    await splashDone();
    hideSplash();   // lo splash si dissolve mentre l'app entra sotto
    enter();
    if (pending.length) runQueue(); else sync();
  } else {
    const minSplash = splashDone();
    try {
      state.me = await api.me();
      if (state.me && !state.me.mustChange) await refresh(false);
    } catch (err) {
      state.me = null;
      KIT.toast(err.message, true);
    }
    await minSplash;
    hideSplash();
    state.me ? enter() : renderLogin();
  }
  watchUpdates();
  markActive();
  setInterval(() => { if (!document.hidden) markActive(); }, 60000);
  document.addEventListener('visibilitychange', markActive);
  addEventListener('pagehide', markActive);
  // aggiornamento automatico: quando si torna sull'app e ogni minuto mentre è aperta
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { runQueue(); sync(); } });
  addEventListener('online', () => { runQueue(); sync(); });
  addEventListener('offline', setSaving);
  setInterval(() => { if (!document.hidden) sync(); }, 60000);
}

// ultimo momento in cui l'app era in uso: se si riapre entro 20 minuti lo splash non riparte
const ACTIVE_KEY = 'presenze.active';
const markActive = () => { try { localStorage.setItem(ACTIVE_KEY, String(Date.now())); } catch { /* niente */ } };
const quiet = document.documentElement.classList.contains('no-splash');

// lo splash dura quanto la composizione del logo; un tocco lo salta
function splashDone() {
  const splash = $('#splash');
  if (quiet) return Promise.resolve();
  if (!splash || matchMedia('(prefers-reduced-motion: reduce)').matches) return new Promise((r) => setTimeout(r, 600));
  return new Promise((r) => {
    const t = setTimeout(r, CONFIG.splashMs);
    splash.addEventListener('pointerdown', () => { clearTimeout(t); r(); }, { once: true });
  });
}

function hideSplash() {
  const splash = $('#splash');
  if (!splash) return;
  if (quiet) { splash.remove(); return; }
  splash.classList.add('out');
  setTimeout(() => splash.remove(), 700);
}

async function refresh(draw = true) {
  const data = await api.loadAll({ since: state.stamp, full: state.full });
  if (data.same) return; // niente di nuovo sul foglio
  const before = JSON.stringify(DATA_KEYS.map((k) => state[k]));
  const c = clean(data);
  DATA_KEYS.forEach((k) => { state[k] = c[k]; });
  touchData();
  state.stamp = data.stamp || '';
  const fresh = state.users.find((u) => u.id === state.me.id);
  const wasMust = state.me.mustChange;
  if (fresh) state.me = { ...state.me, ...fresh };
  saveCache();
  if (!draw) return;
  if (wasMust !== state.me.mustChange) { enter(); return; }
  if (before !== JSON.stringify(DATA_KEYS.map((k) => state[k]))) render(true);
}

function sessionLost(err) {
  clearCache();
  pending = [];
  saveQueue();
  state.me = null;
  KIT.toast(err.message, true);
  renderLogin();
}

// aggiornamento in sottofondo (mai mentre ci sono salvataggi in corso)
let syncing = false;
async function sync() {
  if (!state.me || state.me.mustChange || syncing || pending.length) return;
  syncing = true;
  try {
    await refresh(true);
  } catch (err) {
    if (err.code === 'AUTH' || /sessione|account non attivo/i.test(err.message)) sessionLost(err);
    else if (err.code === 'MUST') { state.me.mustChange = true; saveCache(); enter(); }
    // senza linea: si resta sui dati salvati
  } finally {
    syncing = false;
  }
}

/* ---------- Salvataggi in sottofondo ----------
   Ogni modifica cambia subito lo schermo e finisce in una coda salvata sul telefono.
   La coda si invia al foglio Google in ordine; senza linea aspetta e riprova da sola,
   anche dopo aver chiuso l'app. Gli id dei nuovi elementi li crea l'app, così un nuovo
   tentativo non crea doppioni. Se il foglio rifiuta una modifica compare un avviso e
   lo schermo si riallinea con i dati veri. */

let pending = readJSON(QUEUE_KEY, []);
let queueRunning = false;
let waitingNet = false;
let retryTimer = 0;

function saveQueue() {
  // le modifiche con una password restano solo in memoria, mai salvate sul telefono
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(pending.filter((o) => !o.mem))); } catch { /* memoria piena */ }
}

// indicatore in testata: anello che gira mentre salva; senza linea diventa una piccola etichetta
function setSaving() {
  const el = $('#pc-sync');
  if (!el) return;
  const n = pending.length;
  const offline = navigator.onLine === false;
  const wait = waitingNet || offline;
  // l'anello compare solo se il salvataggio dura più di 700 ms: niente lampi a ogni tocco
  const show = !!n || offline;
  clearTimeout(setSaving.t);
  if (!show) { el.classList.remove('vis'); setSaving.t = setTimeout(() => { if (!pending.length && navigator.onLine !== false) el.hidden = true; }, 250); }
  else if (el.hidden) { el.hidden = false; el.classList.remove('vis'); setSaving.t = setTimeout(() => el.classList.add('vis'), wait ? 0 : 700); }
  else if (wait) el.classList.add('vis');
  el.classList.toggle('wait', wait);
  const txt = wait ? (n ? `Senza linea: ${n === 1 ? '1 modifica' : n + ' modifiche'} in attesa` : 'Senza linea') : 'Salvataggio sul foglio in corso';
  el.title = txt;
  el.setAttribute('aria-label', txt);
  const b = $('b', el);
  if (b) b.textContent = wait ? (n ? `${n} in attesa` : 'Senza linea') : '';
}

/**
 * local(): cambia lo stato subito (può lanciare un errore: allora non succede nulla).
 * op: { a: azione del foglio, p: dati } da inviare in sottofondo.
 */
function mutate(local, op, okMsg) {
  try {
    local();
  } catch (ex) {
    KIT.toast(ex.message, true);
    return false;
  }
  touchData();
  render(true);
  saveCache();
  if (okMsg) KIT.toast(okMsg);
  pending.push(op);
  saveQueue();
  setSaving();
  runQueue();
  return true;
}

async function runQueue() {
  if (queueRunning || !pending.length || !state.me || state.me.mustChange) { setSaving(); return; }
  queueRunning = true;
  clearTimeout(retryTimer);
  let rejected = false;
  try {
    while (pending.length) {
      setSaving();
      try {
        await api.call(pending[0].a, pending[0].p);
        waitingNet = false;
      } catch (ex) {
        if (ex.net) {
          // senza linea o foglio lento: la modifica resta in coda
          if (!waitingNet) KIT.toast('Senza linea: le modifiche partiranno appena torna');
          waitingNet = true;
          retryTimer = setTimeout(runQueue, 15000);
          return;
        }
        if (ex.code === 'AUTH') { sessionLost(ex); return; }
        if (ex.code === 'MUST') { state.me.mustChange = true; saveCache(); enter(); return; }
        rejected = true;
        KIT.toast('Non salvato: ' + ex.message, true);
      }
      pending.shift();
      saveQueue();
    }
  } finally {
    queueRunning = false;
    setSaving();
  }
  if (rejected || !pending.length) { syncing = false; sync(); }
}

// aspetta che la coda sia vuota (o che resti bloccata senza linea)
async function queueIdle(maxMs = 20000) {
  const t0 = Date.now();
  while (pending.length && !waitingNet && Date.now() - t0 < maxMs) await new Promise((r) => setTimeout(r, 200));
  return !pending.length;
}

/* ---------- Versione nuova pubblicata ----------
   Controlla index.html ogni tanto; ricarica solo quando non ci sono salvataggi in coda
   né finestre aperte, altrimenti riprova più tardi. */

function watchUpdates() {
  const mine = ([...document.scripts].map((s) => s.src).find((s) => /app\.js\?v=\d+/.test(s)) || '').match(/v=(\d+)/)?.[1];
  if (!mine) return;
  let last = 0;
  let ready = '';
  const busyNow = () => pending.length || $('.dlg, .busy') || document.activeElement?.matches('input, textarea, select');
  // si ricarica in silenzio (senza splash) e solo quando l'app non si sta usando:
  // appena va in sottofondo, oppure dopo 2 minuti senza tocchi
  const apply = () => {
    if (!ready || busyNow()) return false;
    try { sessionStorage.setItem('presenze.quiet', '1'); } catch { /* niente */ }
    markActive();
    location.replace(location.pathname + '?v=' + ready + location.hash);
    return true;
  };
  let idleT = 0;
  const armIdle = () => { clearTimeout(idleT); if (ready) idleT = setTimeout(() => { if (!apply()) armIdle(); }, 120000); };
  ['pointerdown', 'keydown', 'scroll'].forEach((t) => addEventListener(t, armIdle, { passive: true }));
  const check = async () => {
    if (ready || Date.now() - last < 60000) return;
    last = Date.now();
    try {
      const html = await fetch('index.html?nc=' + Date.now(), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''));
      const v = html.match(/app\.js\?v=(\d+)/)?.[1];
      if (!v || v === mine) return;
      ready = v;
      if (document.hidden) apply(); else armIdle();
    } catch { /* senza linea */ }
  };
  setTimeout(check, 1500);
  document.addEventListener('visibilitychange', () => { if (document.hidden) apply(); else check(); });
  setInterval(check, 15 * 60000);
  if (/[?&]v=\d+/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
}

/* ---------- Pulsante in attesa: anello che gira, niente doppio invio ---------- */

function working(btn, on) {
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle('is-busy', on);
  if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
}

// campo password con il pulsante per vedere cosa si è scritto
const pwField = (label, name, auto, extra = '') => `<label class="fld pc-pw"><small>${label}</small><span class="pc-pw-in"><input name="${name}" type="password" autocomplete="${auto}" required ${extra}><button type="button" class="pc-eye" data-eye aria-label="Mostra la password" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path class="pc-eye-x" d="m4 4 16 16"/></svg></button></span></label>`;
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-eye]');
  if (!b) return;
  e.preventDefault();
  const input = b.parentElement.querySelector('input');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  b.setAttribute('aria-pressed', String(show));
  b.setAttribute('aria-label', show ? 'Nascondi la password' : 'Mostra la password');
  b.classList.toggle('on', show);
}, true);

function showErr(el, msg) {
  el.textContent = msg;
  el.hidden = false;
  el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
}

// controlli dei moduli in italiano e con la grafica dell'app, al posto del fumetto del browser
let invalidShown = false;
document.addEventListener('invalid', (e) => {
  e.preventDefault();
  const el = e.target;
  el.setAttribute('aria-invalid', 'true');
  el.addEventListener('input', () => el.removeAttribute('aria-invalid'), { once: true });
  if (invalidShown) return;
  invalidShown = true;
  setTimeout(() => { invalidShown = false; }, 0);
  const label = (el.closest('label')?.querySelector('small')?.textContent || 'questo campo').replace(/\s*\(.*\)$/, '');
  const v = el.validity;
  const msg = v.valueMissing ? `Compila il campo «${label}».`
    : v.tooShort ? `«${label}»: servono almeno ${el.minLength} caratteri (ora ${el.value.length}).`
      : v.typeMismatch && el.type === 'email' ? 'L\'indirizzo email non è valido.'
        : v.rangeUnderflow || v.rangeOverflow ? `«${label}»: valore fuori dai limiti.`
          : `Controlla il campo «${label}».`;
  const err = el.form?.querySelector('.pc-err');
  if (err) showErr(err, msg); else KIT.toast(msg, true);
  try { el.focus({ preventScroll: false }); } catch { /* niente */ }
}, true);

/* ---------- Finestra di conferma con la grafica dell'app ---------- */

function ask(text, { ok = 'Conferma', danger = false, alt = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    const d = KIT.dialog(`<div class="box pc-ask"><p>${esc(text)}</p><div class="row-btn">
      <button type="button" class="btn sm" data-x>Annulla</button>
      ${alt ? `<button type="button" class="btn sm" data-alt>${esc(alt)}</button>` : ''}
      <button type="button" class="btn sm ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button></div></div>`, (e, dlg) => {
      if (e.target.closest('[data-ok]')) { dlg.remove(); end('ok'); }
      if (e.target.closest('[data-alt]')) { dlg.remove(); end('alt'); }
    });
    new MutationObserver((m, obs) => { if (!d.isConnected) { obs.disconnect(); end(''); } }).observe(document.body, { childList: true });
    if (matchMedia('(hover: hover)').matches) $('[data-ok]', d).focus();
  });
}

/* ---------- Dati di comodo ---------- */

// ricerche per id con indici (prima ogni ricerca scorreva tutto l'elenco: con un anno di storico
// la panoramica faceva decine di migliaia di confronti a ogni ridisegno)
const IDX = new Map();
function indexOf(key, list, keyFn) {
  const c = IDX.get(key);
  if (c && c.list === list && c.len === list.length && c.ver === dataVer) return c.map;
  const map = new Map();
  list.forEach((x) => { const k = keyFn(x); if (keyFn.multi) { let g = map.get(k); if (!g) map.set(k, g = []); g.push(x); } else map.set(k, x); });
  IDX.set(key, { list, len: list.length, ver: dataVer, map });
  return map;
}
let dataVer = 0;
const touchData = () => { dataVer++; };
const byId = (x) => x.id;
const byEvent = Object.assign((a) => a.eventId, { multi: true });
const roleById = (id) => indexOf('roles', state.roles, byId).get(id);
const userById = (id) => indexOf('users', state.users, byId).get(id);
const eventById = (id) => indexOf('events', state.events, byId).get(id);
const assignOfEvent = (id) => indexOf('aev', state.assignments, byEvent).get(id) || [];
const isPast = (ev) => ev.date < todayISO();
const sortEvents = (list, desc = false) => [...list].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) * (desc ? -1 : 1));
const slotsOf = (ev, roleId) => assignOfEvent(ev.id).filter((a) => a.roleId === roleId);
const activeCount = (list) => list.filter((a) => a.status !== STATUS.RIFIUTATO).length;
const neededRoles = (ev) => Object.keys(ev.needs || {}).filter((rid) => roleById(rid) && Number(ev.needs[rid]) > 0);
const firstName = (name) => String(name || '').split(' ')[0];
const when = (ev) => fmtDate(ev.date) + (ev.time ? ' · ore ' + ev.time : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function openSlots(ev) {
  return neededRoles(ev).reduce((sum, rid) => sum + Math.max(0, Number(ev.needs[rid]) - activeCount(slotsOf(ev, rid))), 0);
}

const roleTag = (role) => (role ? `<span class="pc-role" style="--c:${esc(role.color)}"><i></i>${esc(role.name)}</span>` : '');
const STATUS_TXT = { assegnato: 'Da confermare', confermato: 'Confermato', rifiutato: 'Non disponibile' };
const STATUS_CHIP = { assegnato: 'warn', confermato: 'ok', rifiutato: 'bad' };
const EMPTY_ICONS = {
  ok: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><circle cx="16.8" cy="9.5" r="2.5"/><path d="M15.6 14.2c2.6-.3 4.4 1.2 4.9 4.3"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3-8.7 8.7z"/><circle cx="8" cy="8" r="1.4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
};
// stato vuoto: icona leggera, una frase chiara e, se serve, il passo successivo
const empty = (txt, icon = 'ok', action = '') => `<div class="pc-empty"><i class="pc-empty-i" aria-hidden="true"><svg viewBox="0 0 24 24">${EMPTY_ICONS[icon] || EMPTY_ICONS.ok}</svg></i><p>${txt}</p>${action}</div>`;
const phead = (eyebrow, title, sub, extra = '') => `<section class="phead"><p class="eyebrow">${eyebrow}</p><h1>${words(title)}</h1>${sub ? `<p class="psub">${sub}</p>` : ''}${extra}</section>`;

/* ---------- Navigazione ---------- */

const NAV = [
  { id: 'turni', label: 'Turni', icon: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>' },
  { id: 'calendario', label: 'Calendario', icon: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>' },
  { id: 'presenze', label: 'Presenze', admin: true, icon: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>' },
  { id: 'gestione', label: 'Gestione', admin: true, icon: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><circle cx="16.8" cy="9.5" r="2.5"/><path d="M15.6 14.2c2.6-.3 4.4 1.2 4.9 4.3"/>' },
];
const ORDER = ['turni', 'miei', 'calendario', 'presenze', 'gestione', 'persone', 'ruoli', 'profilo'];
const ADMIN_ONLY = ['presenze', 'gestione', 'persone', 'ruoli'];
const NAV_OF = { persone: 'gestione', ruoli: 'gestione', miei: 'turni' };
let current = '';

function routeFromHash() {
  const id = location.hash.replace('#/', '') || 'turni';
  if (!ORDER.includes(id) || (ADMIN_ONLY.includes(id) && !state.me?.isAdmin)) return 'turni';
  return id;
}

// all'ingresso: se la password è da cambiare (prima volta o troppo corta) si chiede subito
function enter() {
  if (state.me?.mustChange) renderMustChange(); else showApp();
}

function renderMustChange() {
  $('#topbar').hidden = true;
  main.classList.remove('pc-still');
  current = '';
  main.innerHTML = `
    <div class="pc-login">
      <form class="card pc-login-card" id="must-form">
        <img src="assets/logo.png" alt="" class="pc-login-logo">
        <h1>Scegli una password nuova</h1>
        <p class="muted">Ciao ${esc(firstName(state.me.name))}! Per proteggere i dati della chiesa serve una password tua, di almeno ${MIN_PASSWORD} caratteri.</p>
        ${pwField('Password attuale', 'old', 'current-password')}
        ${pwField('Nuova password', 'new', 'new-password', `minlength="${MIN_PASSWORD}"`)}
        ${pwField('Ripeti la nuova password', 'again', 'new-password', `minlength="${MIN_PASSWORD}"`)}
        <p class="pc-err" role="alert" hidden></p>
        <button class="btn primary">Salva e continua</button>
        <button type="button" class="btn" data-act="logout">Esci</button>
      </form>
    </div>`;
  $('#must-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = $('.pc-err', e.target);
    const btn = $('.btn.primary', e.target);
    err.hidden = true;
    if (f.get('new') !== f.get('again')) { showErr(err, 'Le due password nuove non coincidono.'); return; }
    working(btn, true);
    try {
      await api.changePassword(f.get('old'), f.get('new'));
      state.me.mustChange = false;
      const row = state.users.find((u) => u.id === state.me.id);
      if (row) row.mustChange = false;
      try { await refresh(false); } catch { /* si aggiorna dopo */ }
      saveCache();
      KIT.toast('Password salvata, grazie!');
      showApp();
    } catch (ex) {
      showErr(err, ex.net ? 'Senza linea: riprova appena torna il segnale.' : ex.message);
    } finally {
      working(btn, false);
    }
  });
}

function showApp() {
  $('#topbar').hidden = false;
  paintMe();
  $('#nav').innerHTML = NAV.filter((n) => !n.admin || state.me.isAdmin)
    .map((n, i) => `<button type="button" class="nav-tab" data-go="${n.id}" style="--i:${i}"><svg class="pc-ni" viewBox="0 0 24 24" aria-hidden="true">${n.icon}</svg><span>${n.id === 'turni' && state.me.isAdmin ? 'Panoramica' : n.label}</span></button>`).join('');
  current = '';
  render();
}

// stessa pagina già aperta: si aggiorna sul posto, senza rifare l'entrata (prima tutto lampeggiava)
function go(id) {
  if (location.hash !== '#/' + id) location.hash = '#/' + id;
  else render(routeFromHash() === current);
}

window.addEventListener('hashchange', () => state.me && render(routeFromHash() === current));

const TITLES = { turni: 'I miei turni', miei: 'I miei turni', calendario: 'Calendario', presenze: 'Presenze', gestione: 'Gestione', persone: 'Persone', ruoli: 'Ruoli', profilo: 'Profilo' };

function render(still = false) {
  const route = routeFromHash();
  const same = route === current;
  const back = ORDER.indexOf(route) < ORDER.indexOf(current);
  const navId = NAV_OF[route] || route;
  document.querySelectorAll('.nav-tab').forEach((t) => {
    const on = t.dataset.go === navId;
    t.classList.toggle('on', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  $('.pc-me').classList.toggle('on', route === 'profilo');
  document.title = `${route === 'turni' && state.me.isAdmin ? 'Panoramica' : TITLES[route]} · Presenze`;
  touchData();
  let html;
  try {
    html = VIEWS[route]();
  } catch (err) {
    // una pagina che non si riesce a disegnare non lascia lo schermo bianco
    console.error(err);
    html = errorView();
  }
  if (same && still) {
    // ridisegno dopo un salvataggio: stessa pagina, si cambia solo ciò che è diverso
    if (!main.classList.contains('pc-still')) main.classList.add('pc-still');
    try { morph(main, html); } catch (err) { console.error(err); main.innerHTML = html; }
    KIT.labels(main);
    main.querySelectorAll('.rv:not(.go)').forEach((x) => x.classList.add('go'));
    KIT.barCaptions(main);
    return;
  }
  main.classList.remove('pc-still');
  current = route;
  KIT.page(main, route, html, back);
  KIT.reveal(main);
  KIT.barCaptions(main);
  requestAnimationFrame(() => KIT.navSync());
}

function errorView() {
  return `${phead('Ops', 'Qualcosa non torna', 'Non riesco a mostrare questa pagina con i dati che ho')}
    <div class="card pc-error rv">${empty('Probabilmente una riga del foglio Google è incompleta. Riprova: se succede ancora, ricarica i dati dal foglio.', 'bell',
    '<div class="pc-btns"><button type="button" class="btn sm" data-go="turni">Torna all\'inizio</button><button type="button" class="btn sm primary" data-act="reload-data">Ricarica i dati</button></div>')}</div>`;
}

/* ---------- Accesso ---------- */

function renderLogin() {
  $('#topbar').hidden = true;
  main.classList.remove('pc-still');
  main.innerHTML = `
    <div class="pc-login">
      <form class="card pc-login-card" id="login-form">
        <img src="assets/logo.png" alt="Logo della chiesa" class="pc-login-logo">
        <h1>${esc(CONFIG.appName)}</h1>
        <p class="muted">Accedi per vedere i tuoi turni</p>
        <label class="fld"><small>Nome utente</small><input name="username" autocomplete="username" required autocapitalize="none" spellcheck="false"></label>
        ${pwField('Password', 'password', 'current-password')}
        <p class="pc-err" role="alert" hidden></p>
        <button class="btn primary">Accedi</button>
        ${api.mode === 'local' ? '<p class="pc-hint">Modalità demo · amministratore <b>admin</b> / <b>admin</b> · utenti <b>marco</b>, <b>giulia</b>, <b>luca</b>, <b>sara</b> con password <b>demo</b></p>' : ''}
      </form>
    </div>`;
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = $('.pc-err', e.target);
    const btn = $('.btn.primary', e.target);
    err.hidden = true;
    working(btn, true);
    try {
      state.stamp = ''; state.full = false;
      state.me = await api.login(f.get('username'), f.get('password'));
      if (!state.me.mustChange) await refresh(false);
      history.replaceState(null, '', '#/turni');
      enter();
    } catch (ex) {
      showErr(err, ex.net ? 'Nessuna connessione: controlla la linea e riprova.' : ex.message);
      $('[name=password]', e.target).select();
    } finally {
      working(btn, false);
    }
  });
  const u = $('[name=username]');
  if (u && matchMedia('(hover: hover)').matches) u.focus();
}

/* ---------- Pagine ---------- */

const VIEWS = {
  turni() {
    return state.me.isAdmin ? dashboard() : personal();
  },

  miei() {
    return personal();
  },

  calendario() {
    return calendarView();
  },
};

function personal() {
  {
    const me = state.me;
    const mineAll = state.assignments.filter((a) => a.userId === me.id).map((a) => ({ a, ev: eventById(a.eventId) })).filter((x) => x.ev);
    const mine = mineAll.filter((x) => !isPast(x.ev)).sort((x, y) => (x.ev.date + x.ev.time).localeCompare(y.ev.date + y.ev.time));
    const toConfirm = mine.filter((x) => x.a.status === STATUS.ASSEGNATO).length;
    const confirmed = mine.filter((x) => x.a.status === STATUS.CONFERMATO).length;
    const past = mineAll.filter((x) => isPast(x.ev) && x.a.presence);
    const present = past.filter((x) => x.a.presence === PRESENCE.PRESENTE).length;

    const open = [];
    sortEvents(state.events.filter((e) => !isPast(e))).forEach((ev) => {
      (me.roleIds || []).forEach((rid) => {
        const need = Number(ev.needs?.[rid] || 0);
        const slots = slotsOf(ev, rid);
        const free = need - activeCount(slots);
        if (need && free > 0 && !slots.some((a) => a.userId === me.id)) {
          const instead = slots.filter((a) => a.status === STATUS.RIFIUTATO).map((a) => firstName(userById(a.userId)?.name)).filter(Boolean);
          open.push({ ev, rid, free, instead });
        }
      });
    });

    // ultime 8 settimane di servizio (per il mini-grafico)
    const weeks = Array(8).fill(0);
    const today = new Date(todayISO() + 'T00:00:00');
    mineAll.filter((x) => isPast(x.ev) && x.a.status !== STATUS.RIFIUTATO).forEach((x) => {
      const w = 7 - Math.floor((today - new Date(x.ev.date + 'T00:00:00')) / (7 * 864e5));
      if (w >= 0 && w < 8) weeks[w]++;
    });

    const mineHtml = mine.length ? mine.map(({ a, ev }, n) => `
      <div class="row pc-shift ${a.status}" style="--n:${n}">
        <span class="pc-day"><b>${esc(fmtDate(ev.date, { day: 'numeric' }))}</b><small>${esc(fmtDate(ev.date, { month: 'short' }).replace('.', ''))}</small></span>
        <span class="pc-shift-t"><b>${esc(ev.title)}</b><small>${esc(when(ev))}</small><span>${roleTag(roleById(a.roleId))}<span class="chip ${STATUS_CHIP[a.status]}">${STATUS_TXT[a.status]}</span></span></span>
        <span class="pc-btns">
          ${a.status !== STATUS.CONFERMATO ? `<button type="button" class="btn sm primary" data-act="set-status" data-id="${a.id}" data-status="confermato">Confermo</button>` : ''}
          ${a.status !== STATUS.RIFIUTATO ? `<button type="button" class="btn sm" data-act="set-status" data-id="${a.id}" data-status="rifiutato">Non posso</button>` : ''}
        </span>
      </div>`).join('') : empty('Nessun turno in programma. Quando ti assegnano un servizio lo trovi qui.', 'cal');

    const byEvent = [];
    open.forEach((o) => { let g = byEvent.find((x) => x.ev === o.ev); if (!g) byEvent.push(g = { ev: o.ev, items: [] }); g.items.push(o); });
    const openHtml = byEvent.length ? byEvent.map(({ ev, items }, n) => `
      <div class="row pc-open" style="--n:${n}">
        <span class="pc-open-h"><b>${esc(ev.title)}</b><small>${esc(when(ev))}</small></span>
        ${items.map(({ rid, free, instead }) => `<span class="pc-open-r"><span>${roleTag(roleById(rid))}<small>${instead.length ? `serve un sostituto per ${esc(instead.join(', '))}` : plural(free, 'posto libero', 'posti liberi')}</small></span><button type="button" class="btn sm primary" data-act="volunteer" data-event="${ev.id}" data-role="${rid}">Mi offro</button></span>`).join('')}
      </div>`).join('') : empty('Tutti i turni dei tuoi ruoli sono coperti.', 'ok');

    const weekday = fmtDate(todayISO(), { weekday: 'long' });
    return `
      ${phead(`${weekday} · i tuoi servizi`, `Ciao ${firstName(me.name)}!`, toConfirm ? `Hai ${plural(toConfirm, 'turno', 'turni')} da confermare` : 'Ecco i tuoi prossimi turni')}
      <div class="kps">
        <div class="kp rv"><small>Prossimi turni</small><b data-count="${mine.length}">${mine.length}</b><span class="kp-s">${plural(confirmed, 'confermato', 'confermati')}</span>${segs(confirmed, mine.length, 'confermati')}</div>
        <div class="kp ${toConfirm ? 'warn' : 'good'} rv"><small>Da confermare</small><b data-count="${toConfirm}">${toConfirm}</b><span class="kp-s">${toConfirm ? 'rispondi qui sotto' : 'tutto a posto'}</span>${segs(toConfirm, mine.length, 'da confermare')}</div>
        <div class="kp ${open.length ? 'bad' : 'good'} rv"><small>Posti da coprire</small><b data-count="${open.length}">${open.length}</b><span class="kp-s">nei tuoi ruoli</span>${bars(weeks, (i) => (i === 7 ? 'questa settimana' : `${7 - i} sett. fa`), ['servizio', 'servizi'])}</div>
        <div class="kp good rv"><small>Presenza</small><b>${past.length ? Math.round((present / past.length) * 100) + '%' : '—'}</b><span class="kp-s">${past.length ? `${present} su ${past.length} servizi` : 'nessun servizio passato'}</span>${segs(present, past.length, 'presenze')}</div>
      </div>
      <div class="grid2" style="margin-top:14px">
        <div class="card rv"><div class="card-h"><h3>I miei prossimi turni</h3>${mine.some((x) => x.a.status !== STATUS.RIFIUTATO) ? '<button type="button" class="btn sm" data-act="ics">Aggiungi al calendario</button>' : `<span class="muted small">${plural(mine.length, 'turno', 'turni')}</span>`}</div><div class="rows">${mineHtml}</div></div>
        <div class="card rv"><div class="card-h"><h3>Turni da coprire nei tuoi ruoli</h3>${open.length ? `<span class="chip bad">${plural(open.length, 'posto', 'posti')}</span>` : ''}</div><div class="rows">${openHtml}</div></div>
        ${awayCard(me.id)}
      </div>`;
  }
}

/* ---------- Date in cui una persona non c'è ---------- */

const awayOf = (userId, date) => state.away.find((a) => a.userId === userId && a.from <= date && a.to >= date);
const shortDate = (iso) => fmtDate(iso, { day: 'numeric', month: 'short' }).replace('.', '');

function awayCard(userId) {
  const list = state.away.filter((a) => a.userId === userId && a.to >= todayISO()).sort((a, b) => a.from.localeCompare(b.from));
  const rows = list.map((a) => `<div class="row pc-away"><span><b>${a.from === a.to ? esc(fmtDate(a.from)) : `dal ${esc(shortDate(a.from))} al ${esc(shortDate(a.to))}`}</b>${a.note ? `<small>${esc(a.note)}</small>` : ''}</span><button type="button" class="btn sm" data-act="del-away" data-id="${a.id}">Togli</button></div>`).join('');
  const t = todayISO();
  return `<div class="card rv"><div class="card-h"><h3>Quando non ci sono</h3><span class="muted small">chi organizza lo vede</span></div>
    ${rows ? `<div class="rows">${rows}</div>` : '<p class="muted small">Segna qui ferie, viaggi o giorni in cui non puoi servire: non verrai proposto per quei turni.</p>'}
    <form class="pc-away-f" id="away-form">
      <label class="fld"><small>Dal</small><input type="date" name="from" required min="${t}" value="${t}"></label>
      <label class="fld"><small>Al</small><input type="date" name="to" required min="${t}" value="${t}"></label>
      <label class="fld pc-away-n"><small>Motivo (facoltativo)</small><input name="note" maxlength="120" placeholder="Es. ferie"></label>
      <button class="btn primary">Aggiungi</button>
    </form></div>`;
}

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'away-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  saveAwayOpt({ from: f.get('from'), to: f.get('to'), note: String(f.get('note') || '').trim() });
});

/* ---------- Turni nel calendario del telefono (.ics) ---------- */

function icsText(items) {
  const z = (d) => d.replace(/[-:]/g, '');
  const escI = (t) => String(t || '').replace(/[\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ev = items.map(({ a, ev }) => {
    const role = roleById(a.roleId)?.name || '';
    let when;
    if (ev.time) {
      const [h, m] = ev.time.split(':').map(Number);
      const end = `${String(Math.min(23, h + 2)).padStart(2, '0')}${String(m).padStart(2, '0')}00`;
      when = `DTSTART;TZID=Europe/Rome:${z(ev.date)}T${z(ev.time)}00\r\nDTEND;TZID=Europe/Rome:${z(ev.date)}T${end}`;
    } else {
      const d = new Date(ev.date + 'T00:00:00'); d.setDate(d.getDate() + 1);
      when = `DTSTART;VALUE=DATE:${z(ev.date)}\r\nDTEND;VALUE=DATE:${z(toISODate(d))}`;
    }
    return ['BEGIN:VEVENT', `UID:${a.id}@presenze-chiesa`, `DTSTAMP:${stamp}`, when, `SUMMARY:${escI(`${ev.title} · ${role}`)}`,
      `DESCRIPTION:${escI(`Turno: ${role}${ev.notes ? '\n' + ev.notes : ''}`)}`, 'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', `DESCRIPTION:${escI(ev.title)}`, 'END:VALARM', 'END:VEVENT'].join('\r\n');
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Presenze Chiesa//IT', 'CALSCALE:GREGORIAN', ...ev, 'END:VCALENDAR'].join('\r\n');
}

function downloadIcs() {
  const items = state.assignments.filter((a) => a.userId === state.me.id && a.status !== STATUS.RIFIUTATO)
    .map((a) => ({ a, ev: eventById(a.eventId) })).filter((x) => x.ev && !isPast(x.ev));
  if (!items.length) { KIT.toast('Nessun turno da aggiungere.'); return; }
  const text = icsText(items);
  const file = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  // il file .ics si apre con il Calendario (su iPhone: «Aggiungi tutti»)
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: 'turni-chiesa.ics' });
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  KIT.toast(`${plural(items.length, 'turno pronto', 'turni pronti')}: apri il file per aggiungerli al calendario`);
}

/* ---------- Panoramica (amministratore) ---------- */

const DAY = 864e5;
const dateOf = (iso) => new Date(iso + 'T00:00:00');
const daysFrom = (iso) => Math.round((dateOf(iso) - dateOf(todayISO())) / DAY);
const addDaysISO = (iso, n) => { const d = dateOf(iso); d.setDate(d.getDate() + n); return toISODate(d); };
function toISODate(d) { const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
function coverage(ev) {
  let need = 0, filled = 0, confirmed = 0;
  neededRoles(ev).forEach((rid) => {
    const n = Number(ev.needs[rid]);
    const slots = slotsOf(ev, rid).filter((a) => a.status !== STATUS.RIFIUTATO);
    need += n;
    filled += Math.min(n, slots.length);
    confirmed += Math.min(n, slots.filter((a) => a.status === STATUS.CONFERMATO).length);
  });
  return { need, filled, confirmed, open: need - filled };
}
function inDays(iso) {
  const d = daysFrom(iso);
  if (d === 0) return 'oggi';
  if (d === 1) return 'domani';
  if (d === -1) return 'ieri';
  return d > 0 ? `tra ${d} giorni` : `${-d} giorni fa`;
}
function greeting() {
  const h = new Date().getHours();
  return h < 13 ? 'Buongiorno' : h < 18 ? 'Buon pomeriggio' : 'Buonasera';
}
function coverBar(c) {
  if (!c.need) return '<small class="pc-cov-n none">nessun ruolo</small>';
  const pct = c.need ? c.filled / c.need : 1;
  return `<span class="pc-cov" title="${c.filled} su ${c.need} posti coperti"><i class="ok" style="--p:${c.need ? c.confirmed / c.need : 0}"></i><i class="warn" style="--p:${c.need ? (c.filled - c.confirmed) / c.need : 0}"></i></span><small class="pc-cov-n ${pct >= 1 ? 'full' : ''}">${c.filled}/${c.need}</small>`;
}

function dashboard() {
  const me = state.me;
  const today = todayISO();
  const upcoming = sortEvents(state.events.filter((e) => !isPast(e)));
  const next30 = upcoming.filter((e) => daysFrom(e.date) <= 30);
  const cov30 = next30.reduce((t, ev) => { const c = coverage(ev); t.need += c.need; t.filled += c.filled; t.confirmed += c.confirmed; return t; }, { need: 0, filled: 0, confirmed: 0 });
  const futureAssign = state.assignments.filter((a) => { const ev = eventById(a.eventId); return ev && !isPast(ev); });
  const toConfirm = futureAssign.filter((a) => a.status === STATUS.ASSEGNATO);
  const declined = futureAssign.filter((a) => a.status === STATUS.RIFIUTATO);
  const openTot = next30.reduce((t, ev) => t + coverage(ev).open, 0);

  // presenze delle ultime 8 settimane
  const weeksPres = Array(8).fill(0), weeksMarked = Array(8).fill(0), weeksOpen = Array(8).fill(0);
  state.assignments.forEach((a) => {
    const ev = eventById(a.eventId);
    if (!ev || !isPast(ev) || !a.presence) return;
    const w = 7 - Math.floor(-daysFrom(ev.date) / 7);
    if (w < 0 || w > 7) return;
    weeksMarked[w]++;
    if (a.presence === PRESENCE.PRESENTE) weeksPres[w]++;
  });
  upcoming.forEach((ev) => { const w = Math.floor(daysFrom(ev.date) / 7); if (w >= 0 && w < 8) weeksOpen[w] += coverage(ev).open; });
  const pres = weeksPres.reduce((x, y) => x + y, 0), marked = weeksMarked.reduce((x, y) => x + y, 0);

  // prossimo servizio
  const nx = upcoming[0];
  let nextHtml = empty('Nessun servizio in programma.', 'cal', '<button type="button" class="btn sm primary" data-act="new-event">+ Nuovo evento</button>');
  if (nx) {
    const c = coverage(nx);
    const roles = neededRoles(nx).map((rid) => {
      const n = Number(nx.needs[rid]);
      const slots = slotsOf(nx, rid);
      const people = slots.map((a) => `<span class="chip ${STATUS_CHIP[a.status]} solo">${esc(userById(a.userId)?.name || '—')}</span>`).join('');
      const miss = n - activeCount(slots);
      return `<div class="pc-nx-r"><span class="pc-nx-role">${roleTag(roleById(rid))}</span><span class="pc-people">${people}${miss > 0 ? `<span class="pc-miss">${miss === 1 ? 'manca 1 persona' : `mancano ${miss} persone`}</span>` : ''}</span></div>`;
    }).join('');
    nextHtml = `
      <div class="pc-nx-head">
        <span class="pc-day big"><b>${esc(fmtDate(nx.date, { day: 'numeric' }))}</b><small>${esc(fmtDate(nx.date, { month: 'short' }).replace('.', ''))}</small></span>
        <span><b class="pc-nx-t">${esc(nx.title)}</b><small>${esc(when(nx))} · ${inDays(nx.date)}</small>${nx.notes ? `<small class="pc-nx-note">${esc(nx.notes)}</small>` : ''}</span>
        <span class="pc-nx-cov">${coverBar(c)}</span>
      </div>
      <div class="pc-nx-roles">${roles || '<small class="muted">Nessun ruolo richiesto.</small>'}</div>
      <div class="pc-btns" style="justify-content:flex-start;margin-top:12px"><button type="button" class="btn sm primary" data-act="open-day" data-date="${nx.date}">Organizza</button></div>`;
  }

  // prossimi servizi
  const list = upcoming.slice(0, 8).map((ev, n) => {
    const c = coverage(ev);
    return `<button type="button" class="row pc-up ${n >= 5 ? 'xtra' : ''}" style="--n:${n}" data-act="open-day" data-date="${ev.date}">
      <span class="pc-day"><b>${esc(fmtDate(ev.date, { day: 'numeric' }))}</b><small>${esc(fmtDate(ev.date, { month: 'short' }).replace('.', ''))}</small></span>
      <span class="pc-up-t"><b>${esc(ev.title)}</b><small>${esc(fmtDate(ev.date, { weekday: 'long' }))}${ev.time ? ' · ' + esc(ev.time) : ''} · ${inDays(ev.date)}</small></span>
      <span class="pc-up-c">${coverBar(c)}</span>
    </button>`;
  }).join('');

  // avvisi
  const alerts = [];
  upcoming.filter((ev) => daysFrom(ev.date) <= 7).forEach((ev) => {
    const o = coverage(ev).open;
    if (o) alerts.push(['bad', `${plural(o, 'posto scoperto', 'posti scoperti')} · ${ev.title}`, `${fmtDate(ev.date)} · ${inDays(ev.date)}`, ev.date]);
  });
  declined.forEach((a) => { const ev = eventById(a.eventId); alerts.push(['bad', `${userById(a.userId)?.name || 'Qualcuno'} non può esserci`, `${roleById(a.roleId)?.name || ''} · ${ev.title}, ${fmtDate(ev.date)}`, ev.date]); });
  toConfirm.filter((a) => daysFrom(eventById(a.eventId).date) <= 7).forEach((a) => { const ev = eventById(a.eventId); alerts.push(['warn', `${userById(a.userId)?.name || 'Qualcuno'} non ha ancora confermato`, `${roleById(a.roleId)?.name || ''} · ${ev.title}, ${fmtDate(ev.date)}`, ev.date]); });
  const unmarked = state.events.filter(isPast).filter((ev) => state.assignments.some((a) => a.eventId === ev.id && a.status !== STATUS.RIFIUTATO && !a.presence));
  if (unmarked.length) alerts.push(['info', `Presenze da segnare in ${plural(unmarked.length, 'servizio', 'servizi')}`, 'Apri la sezione Presenze', '', 'presenze']);
  const noRole = state.users.filter((u) => u.active && !(u.roleIds || []).length);
  if (noRole.length) alerts.push(['info', `${plural(noRole.length, 'persona', 'persone')} senza ruolo`, noRole.map((u) => u.name).join(', '), '', 'persone']);
  const alertsHtml = alerts.length ? alerts.map(([lvl, t, sub, date, go], i) => `<button type="button" class="alert ${lvl} ${i >= 4 ? 'xtra' : ''}" ${go ? `data-go="${go}"` : `data-act="open-day" data-date="${date}"`}><i></i><span><b>${esc(t)}</b><br><small class="muted">${esc(sub)}</small></span></button>`).join('') : '';

  // copertura per ruolo (prossimi 30 giorni)
  const byRole = state.roles.map((r) => {
    let need = 0, filled = 0;
    next30.forEach((ev) => { const n = Number(ev.needs?.[r.id] || 0); if (!n) return; need += n; filled += Math.min(n, activeCount(slotsOf(ev, r.id))); });
    return { r, need, filled };
  }).filter((x) => x.need);
  const rolesHtml = byRole.map(({ r, need, filled }) => `<div class="pc-rc"><span>${roleTag(r)}</span><span class="pc-rc-bar"><i style="--p:${filled / need};--c:${esc(r.color)}"></i></span><small>${filled}/${need}</small></div>`).join('');

  // persone più presenti (ultimi 90 giorni) e meno coinvolte
  const since = addDaysISO(today, -90);
  const counts = state.users.filter((u) => u.active).map((u) => {
    const list = state.assignments.filter((a) => a.userId === u.id && a.status !== STATUS.RIFIUTATO && (eventById(a.eventId)?.date || '') >= since);
    return { u, n: list.length };
  }).sort((a, b) => b.n - a.n || a.u.name.localeCompare(b.u.name));
  const top = counts.filter((x) => x.n).slice(0, 5);
  const maxN = Math.max(1, ...top.map((x) => x.n));
  const quiet = counts.filter((x) => !x.n && (x.u.roleIds || []).length);
  const peopleHtml = (top.length ? top.map(({ u, n }, i) => `<div class="pc-pp" style="--n:${i}">${avatar(u, 'sm')}<span class="pc-pp-t"><b>${esc(u.name)}</b><span class="pc-pp-bar"><i style="--p:${n / maxN}"></i></span></span><small>${plural(n, 'turno', 'turni')}</small></div>`).join('') : '<p class="muted small">Ancora nessun turno negli ultimi 90 giorni.</p>')
    + (quiet.length ? `<p class="pc-quiet"><b>Senza turni da 90 giorni:</b> ${quiet.map((x) => esc(x.u.name)).join(', ')}</p>` : '');

  const mine = futureAssign.filter((a) => a.userId === me.id).length;
  const sub = nx ? `Prossimo servizio: ${nx.title}, ${fmtDate(nx.date, { weekday: 'long', day: 'numeric', month: 'long' }).toLowerCase()}${nx.time ? ' alle ' + nx.time : ''}` : 'Nessun servizio in programma';
  const acts = `<div class="pc-acts"><button type="button" class="btn white" data-act="new-event">+ Nuovo evento</button><button type="button" class="chip-f" data-go="calendario">Apri il calendario</button>${mine ? `<button type="button" class="chip-f" data-act="my-shifts">I miei turni · ${mine}</button>` : ''}</div>`;

  return `
    ${phead(`${fmtDate(today)} · panoramica`, `${greeting()}, ${firstName(me.name)}!`, sub, acts)}
    <div class="kps">
      <div class="kp ${cov30.need && cov30.filled < cov30.need ? 'warn' : 'good'} rv"><small>Copertura 30 giorni</small><b>${cov30.need ? Math.round((cov30.filled / cov30.need) * 100) + '%' : '—'}</b><span class="kp-s">${cov30.filled} su ${cov30.need} posti coperti</span>${segs(cov30.filled, cov30.need, 'posti coperti')}</div>
      <div class="kp ${openTot ? 'bad' : 'good'} rv"><small>Posti scoperti</small><b data-count="${openTot}">${openTot}</b><span class="kp-s">nei prossimi 30 giorni</span>${bars(weeksOpen, (i) => (i === 0 ? 'questa settimana' : `tra ${i} sett.`), ['posto', 'posti'])}</div>
      <div class="kp ${toConfirm.length ? 'warn' : 'good'} rv"><small>Da confermare</small><b data-count="${toConfirm.length}">${toConfirm.length}</b><span class="kp-s">${declined.length ? plural(declined.length, 'rinuncia', 'rinunce') + ' da sostituire' : 'risposte in attesa'}</span>${segs(futureAssign.length - toConfirm.length - declined.length, futureAssign.length, 'confermati')}</div>
      <div class="kp good rv"><small>Presenza 8 settimane</small><b>${marked ? Math.round((pres / marked) * 100) + '%' : '—'}</b><span class="kp-s">${pres} presenti su ${marked} segnati</span>${bars(weeksPres, (i) => (i === 7 ? 'questa settimana' : `${7 - i} sett. fa`), ['presenza', 'presenze'])}</div>
    </div>
    <div class="pc-dash">
      <div class="card rv pc-nx"><div class="card-h"><h3>Prossimo servizio</h3>${nx ? (coverage(nx).need ? `<span class="chip ${coverage(nx).open ? 'bad' : 'ok'}">${coverage(nx).open ? plural(coverage(nx).open, 'posto scoperto', 'posti scoperti') : 'completo'}</span>` : '<span class="chip">nessun ruolo</span>') : ''}</div>${nextHtml}</div>
      <div class="card rv"><div class="card-h"><h3>Avvisi</h3>${alerts.length ? `<span class="chip ${alerts.some((x) => x[0] === 'bad') ? 'bad' : 'warn'}">${alerts.length}</span>` : '<span class="chip ok">tutto a posto</span>'}</div>
        ${alertsHtml ? `<div class="alerts pc-alerts">${alertsHtml}</div>${alerts.length > 4 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${alerts.length})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun avviso: i prossimi servizi sono organizzati.', 'bell')}</div>
      <div class="card rv"><div class="card-h"><h3>Prossimi servizi</h3><span class="muted small">tocca per organizzare</span></div>
        ${list ? `<div class="rows">${list}</div>${upcoming.length > 5 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${Math.min(8, upcoming.length)})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun servizio in programma.', 'cal')}</div>
      <div class="card rv"><div class="card-h"><h3>Copertura per ruolo</h3><span class="muted small">prossimi 30 giorni</span></div>${rolesHtml || empty('Nessun ruolo richiesto nei prossimi 30 giorni.', 'tag')}</div>
      <div class="card rv"><div class="card-h"><h3>Chi serve di più</h3><span class="muted small">ultimi 90 giorni</span></div>${peopleHtml}</div>
    </div>`;
}

/* ---------- Calendario del mese ---------- */

const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];

function calendarView() {
  const admin = state.me.isAdmin;
  const today = todayISO();
  if (!state.calDay) state.calDay = today;
  if (!state.calMonth) state.calMonth = state.calDay.slice(0, 7);
  const [y, m] = state.calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // lunedì = 0
  const daysInMonth = new Date(y, m, 0).getDate();
  const cells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const byDate = {};
  state.events.forEach((ev) => { (byDate[ev.date] = byDate[ev.date] || []).push(ev); });
  const mine = new Set(state.assignments.filter((a) => a.userId === state.me.id && a.status !== STATUS.RIFIUTATO).map((a) => a.eventId));

  let grid = '';
  for (let i = 0; i < cells; i++) {
    const d = new Date(y, m - 1, 1 - startOffset + i);
    const iso = toISODate(d);
    const out = d.getMonth() !== m - 1;
    const evs = sortEvents(byDate[iso] || []);
    const dots = evs.slice(0, 3).map((ev) => {
      const c = coverage(ev);
      const cls = ev.date < today ? 'past' : c.open ? 'bad' : c.confirmed < c.need ? 'warn' : 'ok';
      return `<i class="${cls}"></i>`;
    }).join('');
    const label = evs.length ? `<span class="pc-cal-ev">${esc(evs[0].title)}${evs.length > 1 ? ` +${evs.length - 1}` : ''}</span>` : '';
    grid += `<button type="button" class="pc-cal-d ${out ? 'out' : ''} ${iso === today ? 'today' : ''} ${iso === state.calDay ? 'sel' : ''} ${evs.length ? 'has' : ''} ${evs.some((e) => mine.has(e.id)) ? 'mine' : ''}" data-act="pick-day" data-date="${iso}" ${iso === today ? 'aria-current="date"' : ''} aria-pressed="${iso === state.calDay}" aria-label="${esc(fmtDate(iso))}${evs.length ? ', ' + plural(evs.length, 'evento', 'eventi') : ''}">
      <b>${d.getDate()}</b>${dots ? `<span class="pc-cal-dots">${dots}</span>` : ''}${label}</button>`;
  }
  const monthName = first.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  const monthEvents = sortEvents(state.events.filter((e) => e.date.startsWith(state.calMonth)));
  const monthOpen = monthEvents.filter((e) => !isPast(e)).reduce((t, ev) => t + coverage(ev).open, 0);

  const dayEvents = sortEvents(byDate[state.calDay] || []);
  const dayTitle = fmtDate(state.calDay, { weekday: 'long', day: 'numeric', month: 'long' });
  const dayHtml = dayEvents.length ? dayEvents.map((ev, n) => eventCard(ev, n)).join('')
    : `<div class="card pc-day-empty rv">${empty(`Nessun evento ${state.calDay === today ? 'oggi' : 'in questo giorno'}.`, 'sun')}</div>`;

  const others = monthEvents.filter((e) => e.date !== state.calDay).map((ev, n) => {
    const c = coverage(ev);
    return `<button type="button" class="row pc-up" style="--n:${n}" data-act="pick-day" data-date="${ev.date}">
      <span class="pc-day"><b>${esc(fmtDate(ev.date, { day: 'numeric' }))}</b><small>${esc(fmtDate(ev.date, { weekday: 'short' }).replace('.', ''))}</small></span>
      <span class="pc-up-t"><b>${esc(ev.title)}</b><small>${ev.time ? 'ore ' + esc(ev.time) : ''}</small></span>
      <span class="pc-up-c">${coverBar(c)}</span></button>`;
  }).join('');

  const calActs = `<div class="pc-acts">${admin && monthOpen ? '<button type="button" class="btn white" data-act="propose">Proponi i turni del mese</button>' : ''}${monthEvents.length ? `<button type="button" class="chip-f" data-act="share-month">Condividi o stampa</button>` : ''}</div>`;
  const legend = '<div class="pc-legend"><span><i style="background:var(--ok)"></i>Completo</span><span><i style="background:var(--warn-c)"></i>Da confermare</span><span><i style="background:var(--danger-c)"></i>Posti scoperti</span></div>';
  return `
    ${phead('Calendario', monthName.charAt(0).toUpperCase() + monthName.slice(1), `${plural(monthEvents.length, 'evento', 'eventi')} nel mese${monthOpen ? ' · ' + plural(monthOpen, 'posto da coprire', 'posti da coprire') : ''}`, legend + calActs)}
    <div class="pc-calwrap">
      <div class="card pc-cal rv">
        <div class="pc-cal-h">
          <button type="button" class="tool pc-cal-nav" data-act="cal-month" data-step="-1" aria-label="Mese precedente"><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg></button>
          <b>${esc(monthName.charAt(0).toUpperCase() + monthName.slice(1))}</b>
          <button type="button" class="tool pc-cal-nav" data-act="cal-month" data-step="1" aria-label="Mese successivo"><svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg></button>
          <button type="button" class="btn sm" data-act="pick-day" data-date="${today}">Oggi</button>
        </div>
        <div class="pc-cal-w">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="pc-cal-g">${grid}</div>
      </div>
      <div class="pc-dayside">
        <div class="card pc-day-h rv">
          <div><small class="muted">${state.calDay === today ? 'Oggi' : inDays(state.calDay).replace(/^./, (c) => c.toUpperCase())}</small><h2>${esc(dayTitle.charAt(0).toUpperCase() + dayTitle.slice(1))}</h2></div>
          ${admin ? `<button type="button" class="btn primary" data-act="new-event" data-date="${state.calDay}">+ Evento in questo giorno</button>` : ''}
        </div>
        <div class="pc-events one">${dayHtml}</div>
        ${others ? `<div class="card rv"><div class="card-h"><h3>Altri eventi del mese</h3><span class="muted small">tocca per aprire il giorno</span></div><div class="rows">${others}</div></div>` : ''}
      </div>
    </div>`;
}

function eventCard(ev, n = 0) {
  const admin = state.me.isAdmin;
  const past = isPast(ev);
  const slotsHtml = neededRoles(ev).map((rid) => {
    const need = Number(ev.needs[rid]);
    const slots = slotsOf(ev, rid);
    const count = activeCount(slots);
    const chips = slots.map((a) => {
      const u = userById(a.userId);
      const canRemove = admin || (a.userId === state.me.id && !past);
      const mark = a.presence ? ` <em>${a.presence === PRESENCE.PRESENTE ? '✓' : '✗'}</em>` : '';
      return `<span class="chip ${STATUS_CHIP[a.status]} ${canRemove ? '' : 'solo'}" title="${STATUS_TXT[a.status]}">${esc(u ? u.name : 'Utente rimosso')}${mark}${canRemove ? `<button type="button" class="pc-x" aria-label="Togli dal turno" data-act="unassign" data-id="${a.id}">×</button>` : ''}</span>`;
    }).join('');
    let add = '';
    if (count < need) {
      if (admin) {
        const taken = new Set(slots.map((a) => a.userId));
        const options = state.users.filter((u) => u.active && (u.roleIds || []).includes(rid) && !taken.has(u.id))
          .sort((a, b) => !!awayOf(a.id, ev.date) - !!awayOf(b.id, ev.date) || a.name.localeCompare(b.name))
          .map((u) => `<option value="${u.id}">${esc(u.name)}${awayOf(u.id, ev.date) ? ' (non c\u2019è)' : ''}</option>`).join('');
        add = options ? `<select class="pc-pick" data-act="assign" data-event="${ev.id}" data-role="${rid}" aria-label="Assegna una persona"><option value="">+ Assegna</option>${options}</select>` : '<small class="muted">Nessuno con questo ruolo</small>';
      } else if (!past && (state.me.roleIds || []).includes(rid) && !slots.some((a) => a.userId === state.me.id)) {
        add = `<button type="button" class="btn sm primary" data-act="volunteer" data-event="${ev.id}" data-role="${rid}">Mi offro</button>`;
      }
    }
    return `<li><div class="pc-slot-h">${roleTag(roleById(rid))}<span class="pc-count ${count >= need ? 'full' : ''}">${count}/${need}</span></div><div class="pc-people">${chips}${add}</div></li>`;
  }).join('');
  const freeN = openSlots(ev);
  return `
    <article class="card pc-ev rv ${past ? 'past' : ''}" style="--n:${n}">
      <div class="card-h">
        <div><h3>${esc(ev.title)}</h3><div class="pc-ev-when">${esc(when(ev))}</div></div>
        ${admin ? `<span class="pc-btns"><button type="button" class="btn sm" data-act="edit-event" data-id="${ev.id}">Modifica</button></span>` : (freeN && !past ? `<span class="chip warn">${plural(freeN, 'posto libero', 'posti liberi')}</span>` : '')}
      </div>
      ${ev.notes ? `<p class="pc-note">${esc(ev.notes)}</p>` : ''}
      <ul class="pc-slots">${slotsHtml || '<li class="muted">Nessun ruolo richiesto.</li>'}</ul>
    </article>`;
}

const VIEWS2 = {
  presenze() {
    const past = sortEvents(state.events.filter(isPast), true);
    const pastIds = new Set(past.map((e) => e.id));
    const pastAssign = state.assignments.filter((a) => pastIds.has(a.eventId) && a.status !== STATUS.RIFIUTATO);
    const marked = pastAssign.filter((a) => a.presence);
    const present = marked.filter((a) => a.presence === PRESENCE.PRESENTE).length;
    const toMark = pastAssign.length - marked.length;

    const rows = state.users.filter((u) => u.active).map((u) => {
      const list = pastAssign.filter((a) => a.userId === u.id);
      const pres = list.filter((a) => a.presence === PRESENCE.PRESENTE).length;
      const abs = list.filter((a) => a.presence === PRESENCE.ASSENTE).length;
      return { u, total: list.length, pres, abs, pct: pres + abs ? Math.round((pres / (pres + abs)) * 100) : null };
    }).sort((a, b) => b.total - a.total || a.u.name.localeCompare(b.u.name));

    const table = `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th class="l">Persona</th><th>Turni</th><th>Presente</th><th>Assente</th><th>Presenza</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td class="l"><b>${esc(r.u.name)}</b><small>${(r.u.roleIds || []).map((x) => esc(roleById(x)?.name || '')).filter(Boolean).join(' · ') || 'nessun ruolo'}</small></td><td>${r.total}</td><td>${r.pres}</td><td>${r.abs}</td><td>${r.pct === null ? '—' : `<span class="pc-bar"><i style="--p:${r.pct / 100}"></i></span>${r.pct}%`}</td></tr>`).join('')}</tbody>
    </table></div>`;

    const events = past.map((ev, i) => {
      const list = pastAssign.filter((a) => a.eventId === ev.id);
      return `<div class="pc-mark-ev ${i >= 3 ? 'xtra' : ''}">
        <h4>${esc(ev.title)} <small>· ${esc(fmtDate(ev.date))}</small></h4>
        ${list.length ? list.map((a) => `<div class="pc-mark-row">
            <span class="pc-mark-who"><b>${esc(userById(a.userId)?.name || 'Utente rimosso')}</b>${roleTag(roleById(a.roleId))}</span>
            <span class="pc-seg" role="group" aria-label="Presenza di ${esc(userById(a.userId)?.name || 'utente rimosso')}">
              <button type="button" class="${a.presence === PRESENCE.PRESENTE ? 'on ok' : ''}" aria-pressed="${a.presence === PRESENCE.PRESENTE}" data-act="presence" data-id="${a.id}" data-value="presente">Presente</button>
              <button type="button" class="${a.presence === PRESENCE.ASSENTE ? 'on bad' : ''}" aria-pressed="${a.presence === PRESENCE.ASSENTE}" data-act="presence" data-id="${a.id}" data-value="assente">Assente</button>
            </span></div>`).join('') : '<p class="muted small">Nessun turno assegnato.</p>'}
      </div>`;
    }).join('');

    return `
      ${phead('Presenze', 'Chi c’era', state.full ? 'Tutto lo storico dei servizi passati' : 'Servizi degli ultimi 12 mesi', `<div class="pc-acts">${state.full ? '' : '<button type="button" class="chip-f" data-act="full-history">Carica tutto lo storico</button>'}</div>`)}
      <div class="kps pc-k3">
        <div class="kp rv"><small>Servizi passati</small><b data-count="${past.length}">${past.length}</b><span class="kp-s">${plural(pastAssign.length, 'turno', 'turni')} assegnati</span>${segs(marked.length, pastAssign.length, 'segnati')}</div>
        <div class="kp ${toMark ? 'warn' : 'good'} rv"><small>Da segnare</small><b data-count="${toMark}">${toMark}</b><span class="kp-s">${toMark ? 'presenze mancanti' : 'tutto segnato'}</span>${segs(toMark, pastAssign.length, 'da segnare')}</div>
        <div class="kp good rv"><small>Presenza media</small><b>${marked.length ? Math.round((present / marked.length) * 100) + '%' : '—'}</b><span class="kp-s">${present} su ${marked.length} segnati</span>${segs(present, marked.length, 'presenti')}</div>
      </div>
      <div class="grid2" style="margin-top:14px">
        <div class="card rv"><div class="card-h"><h3>Segna le presenze</h3><span class="muted small">${plural(past.length, 'evento', 'eventi')}</span></div>
          ${events ? `<div class="pc-marks">${events}</div>${past.length > 3 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${past.length})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun servizio passato da segnare.', 'ok')}
        </div>
        <div class="card rv"><div class="card-h"><h3>Riepilogo per persona</h3><span class="muted small">persone attive</span></div>${table}</div>
      </div>`;
  },

  gestione() {
    const active = state.users.filter((u) => u.active).length;
    const admins = state.users.filter((u) => u.isAdmin).length;
    const noRole = state.users.filter((u) => u.active && !(u.roleIds || []).length).length;
    return `
      ${phead('Gestione', 'Persone e ruoli', 'Crea gli account, assegna i ruoli e decidi chi è amministratore')}
      <div class="card rv"><div class="card-h"><h3>Scegli cosa gestire</h3></div>
        <div class="tiles pc-gtiles">
          <button type="button" class="tile go" style="--i:0" data-go="persone"><span class="tile-h"><i></i>Persone</span><span class="tile-n"><b>${state.users.length}</b> account</span><span class="tile-s">${plural(active, 'attivo', 'attivi')} · ${plural(admins, 'amministratore', 'amministratori')}</span><span class="tile-go">›</span></button>
          <button type="button" class="tile info" style="--i:1" data-go="ruoli"><span class="tile-h"><i></i>Ruoli</span><span class="tile-n"><b>${state.roles.length}</b> ${state.roles.length === 1 ? 'ruolo' : 'ruoli'}</span><span class="tile-s">postazioni e servizi</span><span class="tile-go">›</span></button>
          ${noRole ? `<button type="button" class="tile open" style="--i:2" data-go="persone"><span class="tile-h"><i></i>Senza ruolo</span><span class="tile-n"><b>${noRole}</b> ${noRole === 1 ? 'persona' : 'persone'}</span><span class="tile-s">assegna almeno un ruolo</span><span class="tile-go">›</span></button>` : ''}
        </div>
      </div>`;
  },

  persone() {
    const users = [...state.users].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
    return `
      ${phead('Gestione', 'Persone', plural(users.length, 'account', 'account'), '<div class="pc-acts"><button type="button" class="btn white" data-act="new-user">+ Nuovo account</button></div>')}
      <nav class="crumbs"><button type="button" data-go="gestione">Gestione</button><i>›</i><b>Persone</b></nav>
      <div class="card rv"><div class="pc-people-grid rows">${users.map((u, n) => `
        <div class="row pc-person pc-tap ${u.active ? '' : 'off'}" style="--n:${n}" data-act="edit-user" data-id="${u.id}" tabindex="0" role="button">
          ${avatar(u)}
          <span><b>${esc(u.name)}</b> ${u.isAdmin ? '<span class="chip blue">Admin</span>' : ''} ${u.active ? '' : '<span class="chip">Disattivato</span>'}<br><small>@${esc(u.username)}</small>
            <span class="pc-tags">${(u.roleIds || []).map((r) => roleTag(roleById(r))).join('') || '<small class="muted">Nessun ruolo</small>'}</span></span>
          <button type="button" class="btn sm pc-edit" data-act="edit-user" data-id="${u.id}">Modifica</button><span class="pc-chev">›</span>
        </div>`).join('')}</div></div>`;
  },

  ruoli() {
    return `
      ${phead('Gestione', 'Ruoli', 'Le postazioni e i servizi per cui servono persone', '<div class="pc-acts"><button type="button" class="btn white" data-act="new-role">+ Nuovo ruolo</button></div>')}
      <nav class="crumbs"><button type="button" data-go="gestione">Gestione</button><i>›</i><b>Ruoli</b></nav>
      <div class="card rv"><div class="rows pc-roles-list">${state.roles.map((r, n) => {
        const k = state.users.filter((u) => (u.roleIds || []).includes(r.id)).length;
        return `<div class="row pc-tap" style="--n:${n}" data-act="edit-role" data-id="${r.id}" tabindex="0" role="button"><span class="pc-swatch" style="--c:${esc(r.color)}"></span><span><b>${esc(r.name)}</b><br><small>${plural(k, 'persona', 'persone')}</small></span>
          <button type="button" class="btn sm pc-edit" data-act="edit-role" data-id="${r.id}">Modifica</button><span class="pc-chev">›</span></div>`;
      }).join('') || empty('Nessun ruolo ancora: crea il primo, ad esempio «Mixer audio».', 'tag', '<button type="button" class="btn sm primary" data-act="new-role">+ Nuovo ruolo</button>')}</div></div>`;
  },

  profilo() {
    const me = state.me;
    return `
      ${phead('Profilo', me.name, me.isAdmin ? 'Amministratore' : 'Il tuo account')}
      <div class="grid2 pc-prof">
        <div class="card rv">
          <div class="pc-me-card"><button type="button" class="pc-av-edit" data-act="edit-avatar" aria-label="Modifica avatar">${avatar(me, 'xl')}<i>${me.avatar ? 'Modifica' : 'Crea'}</i></button>
            <div><h3>${esc(me.name)}</h3><small class="muted">@${esc(me.username || '')}</small><div class="pc-tags">${(me.roleIds || []).map((r) => roleTag(roleById(r))).join('') || '<small class="muted">Nessun ruolo</small>'}</div></div></div>
        </div>
        <form class="card rv pc-form" id="pw-form">
          <div class="card-h" style="margin:0"><h3>Cambia password</h3></div>
          ${pwField('Password attuale', 'old', 'current-password')}
          ${pwField(`Nuova password (almeno ${MIN_PASSWORD} caratteri)`, 'new', 'new-password', `minlength="${MIN_PASSWORD}"`)}
          <div><button class="btn primary">Aggiorna password</button></div>
        </form>
        <form class="card rv pc-form" id="mail-form">
          <div class="card-h" style="margin:0"><h3>Promemoria per email</h3></div>
          <p class="muted small">Il giorno prima di ogni turno ricevi un'email. Se qualcuno del tuo ruolo non può esserci, ti arriva la richiesta di sostituirlo.</p>
          <label class="fld"><small>La tua email</small><input type="email" name="email" value="${esc(me.email || '')}" autocomplete="email" placeholder="nome@esempio.it"></label>
          <div><button class="btn primary">Salva email</button></div>
        </form>
        <div class="card rv"><div class="card-h"><h3>App</h3></div>
          <div class="pc-stack">
            <label class="pc-check pc-switch"><input type="checkbox" data-big ${document.documentElement.classList.contains('pc-big') ? 'checked' : ''}>Testo più grande</label>
            <p class="muted small">Per installarla: su iPhone tocca <b>Condividi → Aggiungi alla schermata Home</b>; su Android e computer usa il pulsante <b>Installa</b> in alto o nel menu del browser.</p>
            ${api.mode === 'local' ? `<p class="muted small">Modalità demo: i dati restano solo in questo browser.</p>${me.isAdmin ? '<button type="button" class="btn" data-act="reset-demo">Ripristina dati di prova</button>' : ''}` : ''}
            <button type="button" class="btn danger" data-act="logout">Esci</button>
          </div>
        </div>
      </div>`;
  },
};

Object.assign(VIEWS, VIEWS2);

/* ---------- Finestre ---------- */

function formDialog(title, body, onSubmit, { submit = 'Salva', extra = '' } = {}) {
  const d = KIT.dialog(`<form class="pc-form"><h3>${esc(title)}</h3>${body}<p class="pc-err" hidden></p>
    <div class="row-btn">${extra}<button type="button" class="btn sm" data-x>Annulla</button><button class="btn sm primary">${esc(submit)}</button></div></form>`);
  const form = $('form', d);
  form.addEventListener('click', (e) => {
    const step = e.target.closest('[data-step]');
    if (!step) return;
    const input = $('input', step.parentElement);
    input.value = Math.max(0, Math.min(20, Number(input.value || 0) + Number(step.dataset.step)));
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const err = $('.pc-err', form);
    try {
      onSubmit(new FormData(form)); // controlla e cambia subito lo schermo; il salvataggio va in sottofondo
      d.remove();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
  const first = $('input:not([type=hidden])', form);
  if (first && matchMedia('(hover: hover)').matches) first.focus();
  return d;
}

function eventDialog(ev = null, date = '') {
  // evento nuovo: si parte dalle persone richieste dall'ultimo evento simile, non da zero
  const model = ev ? null : sortEvents(state.events, true).find((e) => e.title === 'Culto domenicale' && neededRoles(e).length) || sortEvents(state.events, true).find((e) => neededRoles(e).length);
  const needs = ev?.needs || model?.needs || {};
  const rows = state.roles.map((r) => `<div class="pc-need">${roleTag(r)}<span class="pc-step"><button type="button" data-step="-1" aria-label="Meno">−</button><input type="number" min="0" max="20" name="need-${r.id}" value="${Number(needs[r.id] || 0)}" aria-label="Persone per ${esc(r.name)}"><button type="button" data-step="1" aria-label="Più">+</button></span></div>`).join('');
  const d = formDialog(ev ? 'Modifica evento' : 'Nuovo evento', `
    <label class="fld"><small>Titolo</small><input name="title" required value="${esc(ev?.title || 'Culto domenicale')}"></label>
    <div class="pc-two">
      <label class="fld"><small>Data</small><input type="date" name="date" required value="${esc(ev?.date || date || state.calDay || todayISO())}"></label>
      <label class="fld"><small>Ora</small><input type="time" name="time" value="${esc(ev?.time || '10:30')}"></label>
    </div>
    <label class="fld"><small>Note (facoltative)</small><input name="notes" value="${esc(ev?.notes || '')}" placeholder="Es. Santa Cena, battesimi…"></label>
    <fieldset><legend>Persone richieste per ruolo</legend><div class="pc-needs">${rows || '<small class="muted">Crea prima i ruoli in Gestione.</small>'}</div></fieldset>
    ${ev ? '' : `<div class="pc-two">
      <label class="fld"><small>Ripeti</small><select name="repeat"><option value="">Solo questa volta</option><option value="7">Ogni settimana</option><option value="14">Ogni due settimane</option><option value="m">Ogni mese (stesso giorno)</option></select></label>
      <label class="fld pc-until" hidden><small>Fino al</small><input type="date" name="until" value="${esc(addDaysISO(date || state.calDay || todayISO(), 56))}"></label>
    </div>`}`,
  (f) => {
    const newNeeds = {};
    state.roles.forEach((r) => { const n = Number(f.get('need-' + r.id)); if (n > 0) newNeeds[r.id] = n; });
    const title = String(f.get('title') || '').trim();
    if (!title || !f.get('date')) throw new Error('Titolo e data sono obbligatori.');
    const repeat = f.get('repeat');
    if (!ev && repeat) {
      const dates = repeatDates(f.get('date'), repeat, f.get('until'));
      if (dates.length < 2) throw new Error('Scegli una data "Fino al" più avanti per ripetere l\'evento.');
      if (dates.length > 60) throw new Error('Al massimo 60 eventi alla volta: scegli una data "Fino al" più vicina.');
      saveEventsOpt(dates.map((date) => ({ title, date, time: f.get('time') || '', notes: f.get('notes') || '', needs: newNeeds })), `${dates.length} eventi creati`);
      return;
    }
    saveEventOpt({ id: ev?.id, title, date: f.get('date'), time: f.get('time') || '', notes: f.get('notes') || '', needs: newNeeds }, ev ? 'Evento aggiornato' : 'Evento creato');
  }, { extra: ev ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '' });
  const rep = $('[name=repeat]', d);
  if (rep) rep.addEventListener('change', () => { $('.pc-until', d).hidden = !rep.value; });
  const del = $('[data-del]', d);
  if (del) del.onclick = async () => {
    d.remove();
    if (await ask(`Eliminare "${ev.title}" di ${fmtDate(ev.date).toLowerCase()} e tutti i suoi turni?`, { ok: 'Elimina', danger: true }) !== 'ok') return;
    mutate(() => {
      state.events = state.events.filter((x) => x.id !== ev.id);
      state.assignments = state.assignments.filter((a) => a.eventId !== ev.id);
    }, { a: 'deleteEvent', p: { id: ev.id } }, 'Evento eliminato');
  };
}

// date di un evento che si ripete: ogni 7 o 14 giorni, oppure ogni mese nello stesso giorno
function repeatDates(start, repeat, until) {
  const out = [];
  if (!until || until < start) return [start];
  const s0 = dateOf(start);
  for (let i = 0; i < 400; i++) {
    let d;
    if (repeat === 'm') {
      d = new Date(s0.getFullYear(), s0.getMonth() + i, s0.getDate());
      if (d.getDate() !== s0.getDate()) continue; // es. 31 in un mese che non lo ha
    } else {
      d = new Date(s0); d.setDate(d.getDate() + i * Number(repeat));
    }
    const iso = toISODate(d);
    if (iso > until) break;
    out.push(iso);
  }
  return out;
}

function userDialog(u = null) {
  const roles = state.roles.map((r) => `<label class="pc-check"><input type="checkbox" name="role" value="${r.id}" ${(u?.roleIds || []).includes(r.id) ? 'checked' : ''}>${roleTag(r)}</label>`).join('');
  const d = formDialog(u ? 'Modifica account' : 'Nuovo account', `
    <label class="fld"><small>Nome e cognome</small><input name="name" required value="${esc(u?.name || '')}"></label>
    <div class="pc-two">
      <label class="fld"><small>Nome utente</small><input name="username" required autocapitalize="none" spellcheck="false" value="${esc(u?.username || '')}"></label>
      <label class="fld"><small>${u ? 'Nuova password (facoltativa)' : 'Password iniziale'}</small><input name="password" type="text" ${u ? '' : 'required'} minlength="${MIN_PASSWORD}" autocomplete="off" placeholder="almeno ${MIN_PASSWORD} caratteri"></label>
    </div>
    <fieldset><legend>Ruoli</legend><div class="pc-checks">${roles || '<small class="muted">Nessun ruolo creato.</small>'}</div></fieldset>
    <label class="fld"><small>Email per i promemoria (facoltativa)</small><input name="email" type="email" value="${esc(u?.email || '')}" autocomplete="off" placeholder="nome@esempio.it"></label>
    <label class="pc-check"><input type="checkbox" name="isAdmin" ${u?.isAdmin ? 'checked' : ''}>Amministratore (gestisce tutto)</label>
    ${u ? `<label class="pc-check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}>Account attivo</label>` : ''}`,
  (f) => {
    saveUserOpt({
      id: u?.id, name: String(f.get('name') || '').trim(), username: String(f.get('username') || '').trim().toLowerCase(), roleIds: f.getAll('role'), email: String(f.get('email') || '').trim(),
      isAdmin: f.get('isAdmin') === 'on', active: u ? f.get('active') === 'on' : true,
    }, f.get('password') || undefined);
  }, { extra: (u && u.id !== state.me.id ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '') + (u ? '<button type="button" class="btn sm" data-avatar>Avatar</button>' : '') });
  const avb = $('[data-avatar]', d);
  if (avb) avb.onclick = () => { d.remove(); avatarDialog(u); };
  const del = $('[data-del]', d);
  if (del) del.onclick = async () => {
    d.remove();
    // chi ha già servito: meglio disattivarlo, così il suo storico resta nelle statistiche
    const served = state.assignments.filter((a) => a.userId === u.id && eventById(a.eventId) && isPast(eventById(a.eventId))).length;
    if (served && u.active) {
      const r = await ask(`${u.name} ha ${plural(served, 'turno passato', 'turni passati')}. Eliminando l'account sparisce anche il suo storico delle presenze. Meglio disattivarlo: non potrà più entrare, ma lo storico resta.`, { ok: 'Disattiva', alt: 'Elimina comunque' });
      if (r === 'ok') { saveUserOpt({ ...u, active: false }); return; }
      if (r !== 'alt') return;
    } else if (await ask(`Eliminare l'account di ${u.name}? Verranno tolti anche i suoi turni.`, { ok: 'Elimina', danger: true }) !== 'ok') return;
    mutate(() => {
      state.users = state.users.filter((x) => x.id !== u.id);
      state.assignments = state.assignments.filter((a) => a.userId !== u.id);
    }, { a: 'deleteUser', p: { id: u.id } }, 'Account eliminato');
  };
}

function roleDialog(r = null) {
  const d = formDialog(r ? 'Modifica ruolo' : 'Nuovo ruolo', `
    <label class="fld"><small>Nome del ruolo</small><input name="name" required value="${esc(r?.name || '')}" placeholder="Es. Postazione mixer"></label>
    <label class="fld"><small>Colore</small><input type="color" name="color" value="${esc(r?.color || '#14917f')}"></label>`,
  (f) => {
    const name = String(f.get('name') || '').trim();
    if (!name) throw new Error('Il ruolo deve avere un nome.');
    saveRoleOpt({ id: r?.id, name, color: f.get('color') || '#666666' });
  },
  { extra: r ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '' });
  const del = $('[data-del]', d);
  if (del) del.onclick = async () => {
    d.remove();
    if (await ask(`Eliminare il ruolo "${r.name}"? Verrà tolto da persone, eventi e turni.`, { ok: 'Elimina', danger: true }) !== 'ok') return;
    mutate(() => {
      state.roles = state.roles.filter((x) => x.id !== r.id);
      state.users.forEach((x) => { x.roleIds = (x.roleIds || []).filter((id) => id !== r.id); });
      state.events.forEach((e) => { if (e.needs) delete e.needs[r.id]; });
      state.assignments = state.assignments.filter((a) => a.roleId !== r.id);
    }, { a: 'deleteRole', p: { id: r.id } }, 'Ruolo eliminato');
  };
}

/* ---------- Azioni (subito sullo schermo, salvataggio in sottofondo) ---------- */

function applyAssignment(next, existing, list = state.assignments) {
  checkAssignment({ me: state.me, next, existing, event: eventById(next.eventId), assignments: list, today: todayISO() });
  if (existing) Object.assign(existing, next); else list.push(next);
}

function saveAssignmentOpt(change, okMsg) {
  const existing = change.id ? state.assignments.find((a) => a.id === change.id) : null;
  if (change.id && !existing) { KIT.toast('Questo turno non esiste più: aggiorno i dati.', true); sync(); return; }
  const next = { ...(existing || {}), ...change, presence: change.presence ?? existing?.presence ?? '' };
  if (!next.id) next.id = uid();
  const row = { id: next.id, eventId: next.eventId, roleId: next.roleId, userId: next.userId, status: next.status, presence: next.presence || '' };
  mutate(() => applyAssignment(next, existing), { a: 'saveAssignment', p: { assignment: row } }, okMsg);
}

function deleteAssignmentOpt(id) {
  const existing = state.assignments.find((a) => a.id === id);
  if (!existing) { sync(); return; }
  mutate(() => {
    checkAssignmentDelete({ me: state.me, existing, event: eventById(existing.eventId), today: todayISO() });
    state.assignments = state.assignments.filter((a) => a.id !== id);
  }, { a: 'deleteAssignment', p: { id } });
}

function saveEventOpt(ev, okMsg) {
  const id = ev.id || uid();
  const row = { id, title: ev.title, date: ev.date, time: ev.time || '', notes: ev.notes || '', needs: ev.needs || {} };
  mutate(() => {
    const e = state.events.find((x) => x.id === id);
    if (e) Object.assign(e, row); else state.events.push({ ...row });
  }, { a: 'saveEvent', p: { event: row } }, okMsg);
}

function saveEventsOpt(list, okMsg) {
  const rows = list.map((ev) => ({ id: uid(), title: ev.title, date: ev.date, time: ev.time || '', notes: ev.notes || '', needs: ev.needs || {} }));
  mutate(() => { rows.forEach((r) => state.events.push({ ...r })); }, { a: 'saveEvents', p: { events: rows } }, okMsg);
}

function saveUserOpt(u, password) {
  const isNew = !u.id;
  if (!u.name || !u.username) throw new Error('Nome e nome utente sono obbligatori.');
  if (!/^[a-z0-9._-]{2,40}$/.test(u.username)) throw new Error('Il nome utente può avere solo lettere, numeri, punto e trattino.');
  if (state.users.some((x) => x.username === u.username && x.id !== u.id)) throw new Error('Nome utente già in uso.');
  if (isNew && !password) throw new Error('Imposta una password per il nuovo account.');
  if (password && String(password).length < MIN_PASSWORD) throw new Error(`La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
  if (u.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.email)) throw new Error('L\'indirizzo email non è valido.');
  if (u.id === state.me.id && (!u.isAdmin || !u.active)) throw new Error('Non puoi togliere l\'accesso amministratore al tuo account.');
  const id = u.id || uid();
  const row = { ...u, id };
  mutate(() => {
    const x = state.users.find((y) => y.id === id);
    if (x) Object.assign(x, row); else state.users.push({ ...row });
    if (id === state.me.id) Object.assign(state.me, row);
  }, { a: 'saveUser', p: { user: row, password }, mem: !!password }, isNew ? 'Account creato' : 'Account aggiornato');
}

function saveRoleOpt(r) {
  const isNew = !r.id;
  const row = { ...r, id: r.id || uid() };
  mutate(() => {
    const x = state.roles.find((y) => y.id === row.id);
    if (x) Object.assign(x, row); else state.roles.push({ ...row });
  }, { a: 'saveRole', p: { role: row } }, isNew ? 'Ruolo creato' : 'Ruolo aggiornato');
}

function saveAwayOpt(a) {
  const row = { id: uid(), userId: a.userId || state.me.id, from: a.from, to: a.to, note: a.note || '' };
  mutate(() => {
    if (!row.from || !row.to) throw new Error('Indica le date di inizio e di fine.');
    if (row.to < row.from) throw new Error('La data di fine viene prima di quella di inizio.');
    state.away.push(row);
  }, { a: 'saveAway', p: { away: row } }, 'Date salvate');
}

function deleteAwayOpt(id) {
  mutate(() => { state.away = state.away.filter((x) => x.id !== id); }, { a: 'deleteAway', p: { id } });
}

/* ---------- Editor dell'avatar ---------- */

function saveAvatarOpt(u, code) {
  mutate(() => {
    const x = state.users.find((y) => y.id === u.id);
    if (x) x.avatar = code;
    if (u.id === state.me.id) state.me.avatar = code;
    paintMe();
  }, { a: 'saveAvatar', p: { userId: u.id, avatar: code } }, 'Avatar salvato');
}

function avatarDialog(u) {
  let a = AV.parse(u.avatar) || AV.random();
  let tab = 'sk';
  const d = KIT.dialog(`<div class="box pc-avd">
    <div class="pc-avd-top"><div class="pc-avd-prev"></div><div><h3>${u.id === state.me.id ? 'Il tuo avatar' : 'Avatar di ' + esc(u.name)}</h3>
      <p class="muted small">Scegli ogni dettaglio: l'anteprima si aggiorna subito.</p>
      <button type="button" class="btn sm" data-rand>Casuale</button></div></div>
    <div class="pc-avd-tabs" role="tablist">${AV.PARTS.map((p) => `<button type="button" role="tab" data-tab="${p.k}">${p.label}</button>`).join('')}</div>
    <div class="pc-avd-opts"></div>
    <div class="row-btn">${u.avatar ? '<button type="button" class="btn sm pc-left" data-clear>Usa le iniziali</button>' : ''}<button type="button" class="btn sm" data-x>Annulla</button><button type="button" class="btn sm primary" data-save>Salva</button></div>
  </div>`, (e, dlg) => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; paint(true); t.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); return; }
    const o = e.target.closest('[data-opt]');
    if (o) { a = { ...a, [tab]: +o.dataset.opt }; paint(false); return; }
    if (e.target.closest('[data-rand]')) { a = AV.random(); paint(false); return; }
    if (e.target.closest('[data-clear]')) { dlg.remove(); saveAvatarOpt(u, ''); return; }
    if (e.target.closest('[data-save]')) { dlg.remove(); saveAvatarOpt(u, AV.stringify(a)); }
  });
  const prev = $('.pc-avd-prev', d), opts = $('.pc-avd-opts', d);
  function paint(newTab) {
    prev.innerHTML = AV.svg(a);
    d.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    const part = AV.PARTS.find((p) => p.k === tab);
    if (part.colors) {
      opts.className = 'pc-avd-opts sw' + (newTab ? ' in' : '');
      opts.innerHTML = part.colors.map((c, i) => `<button type="button" data-opt="${i}" class="${a[tab] === i ? 'on' : ''}" style="--c:${c}" aria-label="Colore ${i + 1}"></button>`).join('');
    } else {
      opts.className = 'pc-avd-opts' + (newTab ? ' in' : '');
      opts.innerHTML = part.names.map((n, i) => `<button type="button" data-opt="${i}" class="${a[tab] === i ? 'on' : ''}">${AV.svg({ ...a, [tab]: i })}<small>${n}</small></button>`).join('');
    }
  }
  paint(true);
}

/* ---------- Condividi il mese (WhatsApp, copia) e stampa ---------- */

function monthTitle() {
  const [y, m] = state.calMonth.split('-').map(Number);
  const t = new Date(y, m - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function monthPlan() {
  return sortEvents(state.events.filter((e) => e.date.startsWith(state.calMonth))).map((ev) => ({
    ev,
    roles: neededRoles(ev).map((rid) => {
      const people = slotsOf(ev, rid).filter((a) => a.status !== STATUS.RIFIUTATO).map((a) => userById(a.userId)?.name).filter(Boolean);
      return { role: roleById(rid), people, miss: Math.max(0, Number(ev.needs[rid]) - people.length) };
    }),
  }));
}

function monthText() {
  const lines = [`*Turni di ${monthTitle().toLowerCase()}*`];
  monthPlan().forEach(({ ev, roles }) => {
    lines.push('', `*${fmtDate(ev.date)}*${ev.time ? ' · ore ' + ev.time : ''} · ${ev.title}${ev.notes ? ' (' + ev.notes + ')' : ''}`);
    roles.forEach(({ role, people, miss }) => {
      lines.push(`• ${role.name}: ${[...people, ...Array(miss).fill('_da coprire_')].join(', ') || '—'}`);
    });
  });
  lines.push('', 'Conferma i tuoi turni nell\'app: ' + location.origin + location.pathname);
  return lines.join('\n');
}

function shareMonth() {
  const text = monthText();
  KIT.dialog(`<div class="box pc-share"><h3>Turni di ${esc(monthTitle().toLowerCase())}</h3>
    <pre class="pc-share-t">${esc(text)}</pre>
    <div class="row-btn">
      <button type="button" class="btn sm" data-x>Chiudi</button>
      <button type="button" class="btn sm" data-print>Stampa o PDF</button>
      <button type="button" class="btn sm" data-copy>Copia</button>
      <button type="button" class="btn sm primary" data-wa>WhatsApp</button>
    </div></div>`, async (e, dlg) => {
    if (e.target.closest('[data-wa]')) { window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank'); }
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(text); KIT.toast('Testo copiato: incollalo dove vuoi'); }
      catch { KIT.toast('Non riesco a copiare: tieni premuto sul testo per selezionarlo', true); }
    }
    if (e.target.closest('[data-print]')) { dlg.remove(); printMonth(); }
  });
}

function printMonth() {
  let el = $('#pc-print');
  if (!el) { el = document.createElement('div'); el.id = 'pc-print'; document.body.appendChild(el); }
  const plan = monthPlan();
  el.innerHTML = `<h1>${esc(CONFIG.appName)} · ${esc(monthTitle())}</h1>
    <table><thead><tr><th>Giorno</th><th>Servizio</th><th>Turni</th></tr></thead><tbody>
    ${plan.map(({ ev, roles }) => `<tr><td><b>${esc(fmtDate(ev.date))}</b>${ev.time ? `<br>ore ${esc(ev.time)}` : ''}</td><td>${esc(ev.title)}${ev.notes ? `<br><small>${esc(ev.notes)}</small>` : ''}</td>
      <td>${roles.map(({ role, people, miss }) => `<div><b>${esc(role.name)}:</b> ${esc(people.join(', '))}${miss ? `${people.length ? ', ' : ''}<em>${miss === 1 ? 'da coprire' : miss + ' da coprire'}</em>` : ''}</div>`).join('')}</td></tr>`).join('')}
    </tbody></table><p class="pc-print-f">Stampato il ${esc(fmtDate(todayISO()).toLowerCase())}</p>`;
  setTimeout(() => window.print(), 50);
}

/* ---------- Proposta automatica dei turni ----------
   Per ogni posto libero del mese sceglie, tra chi ha quel ruolo ed è libero quel giorno,
   chi ha servito meno negli ultimi 90 giorni (contando anche quelli appena proposti),
   evitando chi è già in turno nello stesso evento o ha servito pochi giorni prima. */

function proposeMonth() {
  const today = todayISO();
  const since = addDaysISO(today, -90);
  const events = sortEvents(state.events.filter((e) => e.date.startsWith(state.calMonth) && e.date >= today));
  const load = {};
  const lastDates = {};
  state.users.forEach((u) => { load[u.id] = 0; lastDates[u.id] = []; });
  state.assignments.forEach((a) => {
    const ev = eventById(a.eventId);
    if (!ev || a.status === STATUS.RIFIUTATO || ev.date < since || load[a.userId] === undefined) return;
    load[a.userId]++;
    lastDates[a.userId].push(ev.date);
  });
  const near = (uid0, date) => lastDates[uid0].some((d) => Math.abs(daysBetween(d, date)) < 6);
  const proposal = [];
  events.forEach((ev) => {
    const inEvent = new Set(state.assignments.filter((a) => a.eventId === ev.id && a.status !== STATUS.RIFIUTATO).map((a) => a.userId));
    neededRoles(ev).forEach((rid) => {
      const slots = slotsOf(ev, rid);
      let free = Number(ev.needs[rid]) - activeCount(slots);
      const declined = new Set(slots.map((a) => a.userId)); // chi ha già un posto (anche rifiutato) in questo ruolo
      while (free > 0) {
        const pool = state.users.filter((u) => u.active && (u.roleIds || []).includes(rid) && !inEvent.has(u.id) && !declined.has(u.id) && !awayOf(u.id, ev.date));
        if (!pool.length) break;
        pool.sort((a, b) => (near(a.id, ev.date) - near(b.id, ev.date)) || (load[a.id] - load[b.id]) || a.name.localeCompare(b.name));
        const u = pool[0];
        proposal.push({ id: uid(), eventId: ev.id, roleId: rid, userId: u.id, status: STATUS.ASSEGNATO, presence: '' });
        inEvent.add(u.id); declined.add(u.id); load[u.id]++; lastDates[u.id].push(ev.date);
        free--;
      }
    });
  });
  const missing = events.reduce((t, ev) => t + coverage(ev).open, 0) - proposal.length;
  if (!proposal.length) { KIT.toast('Non trovo nessuno libero per i posti scoperti di questo mese.', true); return; }
  const byEv = {};
  proposal.forEach((p) => { (byEv[p.eventId] = byEv[p.eventId] || []).push(p); });
  KIT.dialog(`<div class="box pc-prop"><h3>Proposta per ${esc(monthTitle().toLowerCase())}</h3>
    <p class="muted small">Ho distribuito ${plural(proposal.length, 'posto', 'posti')} tra chi ha servito meno, saltando chi non c'è. Togli la spunta a chi non vuoi, poi conferma: le persone vedranno il turno «da confermare».${missing > 0 ? ` <b>${plural(missing, 'posto resta', 'posti restano')} scoperti</b>: non c'è nessuno libero con quel ruolo.` : ''}</p>
    <div class="pc-prop-l">${Object.keys(byEv).map((eid) => { const ev = eventById(eid); return `<div class="pc-prop-ev"><b>${esc(fmtDate(ev.date))} · ${esc(ev.title)}</b>
      ${byEv[eid].map((p) => `<label class="pc-check"><input type="checkbox" checked data-p="${p.id}">${roleTag(roleById(p.roleId))}<span>${esc(userById(p.userId)?.name || '')}</span></label>`).join('')}</div>`; }).join('')}</div>
    <div class="row-btn"><button type="button" class="btn sm" data-x>Annulla</button><button type="button" class="btn sm primary" data-ok>Assegna i turni</button></div></div>`, (e, dlg) => {
    if (!e.target.closest('[data-ok]')) return;
    const keep = new Set([...dlg.querySelectorAll('[data-p]:checked')].map((x) => x.dataset.p));
    const chosen = proposal.filter((p) => keep.has(p.id));
    dlg.remove();
    if (!chosen.length) return;
    mutate(() => {
      const list = state.assignments.slice();
      chosen.forEach((p) => applyAssignment({ ...p }, null, list));
      state.assignments = list;
    }, { a: 'saveAssignments', p: { assignments: chosen } }, `${plural(chosen.length, 'turno assegnato', 'turni assegnati')}`);
  });
}

const daysBetween = (a, b) => Math.round((dateOf(b) - dateOf(a)) / DAY);

async function loadFullHistory() {
  state.full = true;
  state.stamp = '';
  KIT.busy('Carico tutto lo storico…');
  try { await refresh(true); render(true); } catch (ex) { state.full = false; KIT.toast(ex.message, true); }
  KIT.busy();
}

/* ---------- Movimenti piccoli e precisi dopo un aggiornamento della pagina ----------
   Web Animations: partono subito, solo transform e opacità, si interrompono se arriva un tocco nuovo. */
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.16, 1, .3, 1)';
function slideMonth(dir) {
  const g = $('.pc-cal-g');
  if (!g || calm() || !g.animate) return;
  g.getAnimations().filter((a) => !(a instanceof CSSAnimation)).forEach((a) => a.cancel());
  g.animate([{ opacity: 0.25, transform: `translate3d(${dir * 18}px, 0, 0)` }, { opacity: 1, transform: 'none' }], { duration: 360, easing: EASE });
  const t = $('.pc-cal-h b');
  if (t) t.animate([{ opacity: 0, transform: `translate3d(${dir * 8}px, 0, 0)` }, { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE });
}
function settle(sel) {
  if (calm()) return;
  main.querySelectorAll(sel).forEach((el, i) => {
    if (!el.animate) return;
    el.getAnimations().filter((a) => !(a instanceof CSSAnimation)).forEach((a) => a.cancel());
    el.animate([{ opacity: 0, transform: 'translate3d(0, 8px, 0)' }, { opacity: 1, transform: 'none' }], { duration: 340, delay: Math.min(i, 4) * 40, easing: EASE, fill: 'backwards' });
  });
}
// pressione come nelle app native: l'effetto parte solo se il dito resta fermo un attimo,
// così scorrendo un elenco le righe non tremano (con :active su iPhone ogni tocco le faceva sobbalzare)
(() => {
  const SEL = 'button, .pc-tap, [role=button]';
  let el = null, x = 0, y = 0, t = 0;
  const off = () => { clearTimeout(t); if (el) el.classList.remove('pressed'); el = null; };
  addEventListener('pointerdown', (e) => {
    off();
    const target = e.target.closest?.(SEL);
    if (!target || target.disabled) return;
    el = target; x = e.clientX; y = e.clientY;
    t = setTimeout(() => el && el.classList.add('pressed'), e.pointerType === 'touch' ? 70 : 0);
  }, { passive: true });
  addEventListener('pointermove', (e) => { if (el && Math.hypot(e.clientX - x, e.clientY - y) > 8) off(); }, { passive: true });
  ['pointerup', 'pointercancel', 'scroll', 'blur'].forEach((ev) => addEventListener(ev, () => { if (el) setTimeout(off, 90); }, { passive: true, capture: true }));
})();

const ACTIONS = {
  'set-status': (el) => saveAssignmentOpt({ id: el.dataset.id, status: el.dataset.status },
    el.dataset.status === STATUS.CONFERMATO ? 'Turno confermato, grazie!' : 'Segnato come non disponibile'),
  volunteer: (el) => saveAssignmentOpt({ eventId: el.dataset.event, roleId: el.dataset.role, userId: state.me.id, status: STATUS.CONFERMATO, presence: '' }, 'Grazie! Sei in turno'),
  unassign: (el) => deleteAssignmentOpt(el.dataset.id),
  presence: (el) => {
    const a = state.assignments.find((x) => x.id === el.dataset.id);
    if (!a) { sync(); return; }
    saveAssignmentOpt({ id: a.id, presence: a.presence === el.dataset.value ? '' : el.dataset.value });
  },
  'new-event': (el) => eventDialog(null, el.dataset.date),
  'pick-day': (el) => {
    const monthBefore = state.calMonth;
    const changed = state.calDay !== el.dataset.date;
    state.calDay = el.dataset.date;
    state.calMonth = el.dataset.date.slice(0, 7);
    render(true);
    if (monthBefore !== state.calMonth) slideMonth(state.calMonth > monthBefore ? 1 : -1);
    if (changed) settle('.pc-dayside > *');
    if (matchMedia('(max-width: 999px)').matches) requestAnimationFrame(() => document.querySelector('.pc-dayside')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  },
  'cal-month': (el) => {
    const [y, m] = state.calMonth.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(el.dataset.step), 1);
    state.calMonth = toISODate(d).slice(0, 7);
    const t = todayISO();
    state.calDay = t.startsWith(state.calMonth) ? t : state.calMonth + '-01';
    render(true);
    slideMonth(Number(el.dataset.step));
    settle('.pc-dayside > *');
  },
  'open-day': (el) => {
    state.calDay = el.dataset.date;
    state.calMonth = el.dataset.date.slice(0, 7);
    go('calendario');
  },
  'my-shifts': () => go('miei'),
  ics: () => downloadIcs(),
  'del-away': (el) => deleteAwayOpt(el.dataset.id),
  'share-month': () => shareMonth(),
  propose: () => proposeMonth(),
  'full-history': () => loadFullHistory(),
  'reload-data': async () => {
    state.stamp = '';
    KIT.busy('Ricarico i dati dal foglio…');
    try { await refresh(false); current = ''; render(); } catch (ex) { KIT.toast(ex.net ? 'Senza linea: riprova appena torna il segnale.' : ex.message, true); }
    KIT.busy();
  },
  'edit-event': (el) => eventDialog(eventById(el.dataset.id)),
  'new-user': () => userDialog(),
  'edit-user': (el) => userDialog(userById(el.dataset.id)),
  'edit-avatar': () => avatarDialog(state.me),
  'new-role': () => roleDialog(),
  'edit-role': (el) => roleDialog(roleById(el.dataset.id)),
  'reset-demo': async () => {
    if (await ask('Ripristinare i dati di prova? Le modifiche fatte in questo browser andranno perse.', { ok: 'Ripristina', danger: true }) !== 'ok') return;
    pending = []; saveQueue();
    clearCache();
    await api.resetDemo();
    state.me = null;
    renderLogin();
  },
  logout: async () => {
    if (pending.length) KIT.busy('Invio le ultime modifiche…');
    const idle = await queueIdle();
    KIT.busy();
    if (!idle && await ask(`Ci ${pending.length === 1 ? 'è 1 modifica non ancora inviata' : `sono ${pending.length} modifiche non ancora inviate`} al foglio. Uscendo andranno perse.`, { ok: 'Esci lo stesso', danger: true }) !== 'ok') return;
    pending = []; saveQueue();
    clearCache();
    state.stamp = ''; state.full = false;
    await api.logout().catch(() => {});
    state.me = null;
    renderLogin();
  },
};

document.addEventListener('click', (e) => {
  if (e.target.closest('.dlg')) return; // le finestre gestiscono i propri clic
  const nav = e.target.closest('[data-go]');
  if (nav) { e.preventDefault(); go(nav.dataset.go); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT') return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});

// righe che si aprono con un tocco: raggiungibili anche con la tastiera (Tab, poi Invio o Spazio)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target;
  if (!el.matches?.('[data-act], [data-go]') || el.matches('button, a, select, input, textarea')) return;
  e.preventDefault();
  el.click();
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.act === 'assign' && el.value) {
    const name = userById(el.value)?.name;
    saveAssignmentOpt({ eventId: el.dataset.event, roleId: el.dataset.role, userId: el.value, status: STATUS.ASSEGNATO, presence: '' }, `${name} assegnato al turno`);
  }
});

document.addEventListener('change', (e) => {
  if (!e.target.matches('[data-big]')) return;
  const on = e.target.checked;
  localStorage.setItem(BIG_KEY, on ? '1' : '0');
  document.documentElement.classList.toggle('pc-big', on);
});

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'mail-form') return;
  e.preventDefault();
  const email = String(new FormData(e.target).get('email') || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { KIT.toast('L\'indirizzo email non è valido.', true); return; }
  mutate(() => {
    state.me.email = email;
    const row = state.users.find((u) => u.id === state.me.id);
    if (row) row.email = email;
  }, { a: 'saveProfile', p: { email } }, email ? 'Email salvata: riceverai i promemoria' : 'Email tolta');
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'pw-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = $('.btn.primary', e.target);
  working(btn, true);
  try {
    await api.changePassword(f.get('old'), f.get('new'));
    e.target.reset();
    KIT.toast('Password aggiornata');
  } catch (ex) {
    KIT.toast(ex.net ? 'Senza linea: la password non è cambiata, riprova più tardi.' : ex.message, true);
  } finally {
    working(btn, false);
  }
});

start();
