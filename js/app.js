import { CONFIG } from './config.js';
import { createApi } from './data/index.js';
import { STATUS, PRESENCE, checkAssignment, checkAssignmentDelete } from './data/rules.js';
import { esc, fmtDate, todayISO, initials } from './util.js';
import * as AV from './avatar.js';

// Grafica e movimento: kit/kit.js (window.KIT), caricato prima di questo file.
const KIT = window.KIT;
const { words, bars, segs } = KIT;
const api = createApi();
const state = { me: null, users: [], roles: [], events: [], assignments: [], calMonth: '', calDay: '' };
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

const CACHE_KEY = 'presenze.cache.v1';
const DATA_KEYS = ['users', 'roles', 'events', 'assignments'];
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function saveCache() {
  if (!state.me) return;
  try {
    const data = { me: state.me, at: Date.now() };
    DATA_KEYS.forEach((k) => { data[k] = state[k]; });
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch { /* memoria piena: si va avanti senza */ }
}
function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch { return null; }
}
const clearCache = () => localStorage.removeItem(CACHE_KEY);

async function start() {
  const cached = readCache();
  await api.init().catch(() => {});
  if (cached?.me) {
    // dati salvati: si apre subito, poi si aggiornano
    DATA_KEYS.forEach((k) => { state[k] = cached[k] || []; });
    state.me = cached.me;
    await splashDone();
    hideSplash();   // lo splash si dissolve mentre l'app entra sotto
    showApp();
    sync();
  } else {
    const minSplash = splashDone();
    try {
      state.me = await api.me();
      if (state.me) await refresh(false);
    } catch (err) {
      state.me = null;
      KIT.toast(err.message, true);
    }
    await minSplash;
    hideSplash();
    state.me ? showApp() : renderLogin();
  }
  KIT.spotlight();
  KIT.noZoom();
  KIT.pwa({ name: 'Presenze', icon: 'icone/icona-192.png' });
  KIT.autoUpdate('app.js');
  // aggiornamento automatico: quando si torna sull'app e ogni minuto mentre è aperta
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(() => { if (!document.hidden) sync(); }, 60000);
}

// lo splash dura quanto la composizione del logo; un tocco lo salta
function splashDone() {
  const splash = $('#splash');
  if (!splash || matchMedia('(prefers-reduced-motion: reduce)').matches) return new Promise((r) => setTimeout(r, 600));
  return new Promise((r) => {
    const t = setTimeout(r, CONFIG.splashMs);
    splash.addEventListener('pointerdown', () => { clearTimeout(t); r(); }, { once: true });
  });
}

function hideSplash() {
  const splash = $('#splash');
  if (!splash) return;
  splash.classList.add('out');
  setTimeout(() => splash.remove(), 700);
}

async function refresh(draw = true) {
  const data = await api.loadAll();
  const before = JSON.stringify(DATA_KEYS.map((k) => state[k]));
  DATA_KEYS.forEach((k) => { state[k] = data[k] || []; });
  const fresh = state.users.find((u) => u.id === state.me.id);
  if (fresh) state.me = { ...state.me, ...fresh };
  saveCache();
  if (draw && before !== JSON.stringify(DATA_KEYS.map((k) => state[k]))) render(true);
}

// aggiornamento in sottofondo (mai mentre ci sono salvataggi in corso)
let syncing = false;
async function sync() {
  if (!state.me || syncing || queueLen) return;
  syncing = true;
  try {
    await refresh(true);
  } catch (err) {
    if (/sessione|accedi|account non attivo/i.test(err.message)) {
      clearCache();
      state.me = null;
      KIT.toast(err.message, true);
      renderLogin();
    }
    // senza linea: si resta sui dati salvati
  } finally {
    syncing = false;
  }
}

/* ---------- Salvataggi in sottofondo ----------
   Ogni modifica cambia subito lo schermo; il foglio Google viene aggiornato dopo, in ordine.
   Se il salvataggio non riesce, lo schermo torna com'era e compare un avviso. */

let queue = Promise.resolve();
let queueLen = 0;
const idMap = {};                       // id provvisori → id veri dati dal foglio
const realId = (id) => idMap[id] || id;
const tmpId = () => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function setSaving() {
  const el = $('#pc-sync');
  if (el) el.hidden = queueLen === 0;
}

function replaceId(tmp, real) {
  if (!real || tmp === real) return;
  idMap[tmp] = real;
  DATA_KEYS.forEach((k) => state[k].forEach((x) => {
    if (x.id === tmp) x.id = real;
    if (x.eventId === tmp) x.eventId = real;
    if (x.userId === tmp) x.userId = real;
    if (x.roleId === tmp) x.roleId = real;
    if (Array.isArray(x.roleIds)) x.roleIds = x.roleIds.map((r) => (r === tmp ? real : r));
    if (x.needs && tmp in x.needs) { x.needs[real] = x.needs[tmp]; delete x.needs[tmp]; }
  }));
}

/**
 * local(): cambia lo stato subito (può lanciare un errore: allora non succede nulla).
 * remote(): salva sul foglio; se restituisce { tmp, id } l'id provvisorio viene sostituito.
 */
function mutate(local, remote, okMsg) {
  const snapshot = JSON.stringify(DATA_KEYS.map((k) => state[k]));
  try {
    local();
  } catch (ex) {
    KIT.toast(ex.message, true);
    return;
  }
  render(true);
  saveCache();
  if (okMsg) KIT.toast(okMsg);
  queueLen++;
  setSaving();
  queue = queue.then(async () => {
    try {
      const r = await remote();
      if (r && r.tmp) { replaceId(r.tmp, r.id); saveCache(); }
    } catch (ex) {
      const old = JSON.parse(snapshot);
      DATA_KEYS.forEach((k, i) => { state[k] = old[i]; });
      const meRow = state.users.find((u) => u.id === state.me.id);
      if (meRow) Object.assign(state.me, meRow);
      paintMe();
      render(true);
      saveCache();
      KIT.toast('Non salvato: ' + ex.message, true);
    } finally {
      queueLen--;
      setSaving();
    }
  });
}

/* ---------- Dati di comodo ---------- */

const roleById = (id) => state.roles.find((r) => r.id === id);
const userById = (id) => state.users.find((u) => u.id === id);
const eventById = (id) => state.events.find((e) => e.id === id);
const isPast = (ev) => ev.date < todayISO();
const sortEvents = (list, desc = false) => [...list].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) * (desc ? -1 : 1));
const slotsOf = (ev, roleId) => state.assignments.filter((a) => a.eventId === ev.id && a.roleId === roleId);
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
const empty = (txt) => `<p class="pc-empty">${txt}</p>`;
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

function showApp() {
  $('#topbar').hidden = false;
  paintMe();
  $('#nav').innerHTML = NAV.filter((n) => !n.admin || state.me.isAdmin)
    .map((n, i) => `<button type="button" class="nav-tab" data-go="${n.id}" style="--i:${i}"><svg class="pc-ni" viewBox="0 0 24 24" aria-hidden="true">${n.icon}</svg><span>${n.id === 'turni' && state.me.isAdmin ? 'Panoramica' : n.label}</span></button>`).join('');
  current = '';
  render();
}

function go(id) {
  if (location.hash !== '#/' + id) location.hash = '#/' + id;
  else render();
}

window.addEventListener('hashchange', () => state.me && render());

function render(still = false) {
  const route = routeFromHash();
  const same = route === current;
  const back = ORDER.indexOf(route) < ORDER.indexOf(current);
  const navId = NAV_OF[route] || route;
  document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('on', t.dataset.go === navId));
  $('.pc-me').classList.toggle('on', route === 'profilo');
  const html = VIEWS[route]();
  if (same && still) {
    // ridisegno dopo un salvataggio: stessa pagina, nessuna animazione di entrata
    if (main.innerHTML === html) return;
    main.classList.add('pc-still');
    KIT.page(main, route, html, false);
    main.querySelectorAll('.rv').forEach((x) => x.classList.add('go'));
    return;
  }
  main.classList.remove('pc-still');
  current = route;
  KIT.page(main, route, html, back);
  KIT.reveal(main);
  KIT.barCaptions(main);
  requestAnimationFrame(() => KIT.navSync());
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
        <label class="fld"><small>Password</small><input name="password" type="password" autocomplete="current-password" required></label>
        <p class="pc-err" hidden></p>
        <button class="btn primary">Accedi</button>
        ${api.mode === 'local' ? '<p class="pc-hint">Modalità demo · amministratore <b>admin</b> / <b>admin</b> · utenti <b>marco</b>, <b>giulia</b>, <b>luca</b>, <b>sara</b> con password <b>demo</b></p>' : ''}
      </form>
    </div>`;
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = $('.pc-err', e.target);
    const btn = $('button', e.target);
    btn.disabled = true;
    try {
      state.me = await api.login(f.get('username'), f.get('password'));
      await refresh(false);
      history.replaceState(null, '', '#/turni');
      showApp();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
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
        if (need && free > 0 && !slots.some((a) => a.userId === me.id)) open.push({ ev, rid, free });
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
      </div>`).join('') : empty('Nessun turno in programma.');

    const byEvent = [];
    open.forEach((o) => { let g = byEvent.find((x) => x.ev === o.ev); if (!g) byEvent.push(g = { ev: o.ev, items: [] }); g.items.push(o); });
    const openHtml = byEvent.length ? byEvent.map(({ ev, items }, n) => `
      <div class="row pc-open" style="--n:${n}">
        <span class="pc-open-h"><b>${esc(ev.title)}</b><small>${esc(when(ev))}</small></span>
        ${items.map(({ rid, free }) => `<span class="pc-open-r"><span>${roleTag(roleById(rid))}<small>${plural(free, 'posto libero', 'posti liberi')}</small></span><button type="button" class="btn sm primary" data-act="volunteer" data-event="${ev.id}" data-role="${rid}">Mi offro</button></span>`).join('')}
      </div>`).join('') : empty('Tutti i turni dei tuoi ruoli sono coperti.');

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
        <div class="card rv"><div class="card-h"><h3>I miei prossimi turni</h3><span class="muted small">${plural(mine.length, 'turno', 'turni')}</span></div><div class="rows">${mineHtml}</div></div>
        <div class="card rv"><div class="card-h"><h3>Turni da coprire nei tuoi ruoli</h3>${open.length ? `<span class="chip bad">${plural(open.length, 'posto', 'posti')}</span>` : ''}</div><div class="rows">${openHtml}</div></div>
      </div>`;
  }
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
  let nextHtml = empty('Nessun servizio in programma. Crea un evento dal calendario.');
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
      <div class="card rv pc-nx"><div class="card-h"><h3>Prossimo servizio</h3>${nx ? `<span class="chip ${coverage(nx).open ? 'bad' : 'ok'}">${coverage(nx).open ? plural(coverage(nx).open, 'posto scoperto', 'posti scoperti') : 'completo'}</span>` : ''}</div>${nextHtml}</div>
      <div class="card rv"><div class="card-h"><h3>Avvisi</h3>${alerts.length ? `<span class="chip ${alerts.some((x) => x[0] === 'bad') ? 'bad' : 'warn'}">${alerts.length}</span>` : '<span class="chip ok">tutto a posto</span>'}</div>
        ${alertsHtml ? `<div class="alerts pc-alerts">${alertsHtml}</div>${alerts.length > 4 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${alerts.length})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun avviso: i prossimi servizi sono organizzati.')}</div>
      <div class="card rv"><div class="card-h"><h3>Prossimi servizi</h3><span class="muted small">tocca per organizzare</span></div>
        ${list ? `<div class="rows">${list}</div>${upcoming.length > 5 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${Math.min(8, upcoming.length)})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun servizio in programma.')}</div>
      <div class="card rv"><div class="card-h"><h3>Copertura per ruolo</h3><span class="muted small">prossimi 30 giorni</span></div>${rolesHtml || empty('Nessun ruolo richiesto nei prossimi 30 giorni.')}</div>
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
    grid += `<button type="button" class="pc-cal-d ${out ? 'out' : ''} ${iso === today ? 'today' : ''} ${iso === state.calDay ? 'sel' : ''} ${evs.length ? 'has' : ''} ${evs.some((e) => mine.has(e.id)) ? 'mine' : ''}" data-act="pick-day" data-date="${iso}" aria-label="${esc(fmtDate(iso))}${evs.length ? ', ' + plural(evs.length, 'evento', 'eventi') : ''}">
      <b>${d.getDate()}</b>${dots ? `<span class="pc-cal-dots">${dots}</span>` : ''}${label}</button>`;
  }
  const monthName = first.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  const monthEvents = sortEvents(state.events.filter((e) => e.date.startsWith(state.calMonth)));
  const monthOpen = monthEvents.filter((e) => !isPast(e)).reduce((t, ev) => t + coverage(ev).open, 0);

  const dayEvents = sortEvents(byDate[state.calDay] || []);
  const dayTitle = fmtDate(state.calDay, { weekday: 'long', day: 'numeric', month: 'long' });
  const dayHtml = dayEvents.length ? dayEvents.map((ev, n) => eventCard(ev, n)).join('')
    : `<div class="card pc-day-empty">${empty(`Nessun evento ${state.calDay === today ? 'oggi' : 'in questo giorno'}.`)}</div>`;

  const others = monthEvents.filter((e) => e.date !== state.calDay).map((ev, n) => {
    const c = coverage(ev);
    return `<button type="button" class="row pc-up" style="--n:${n}" data-act="pick-day" data-date="${ev.date}">
      <span class="pc-day"><b>${esc(fmtDate(ev.date, { day: 'numeric' }))}</b><small>${esc(fmtDate(ev.date, { weekday: 'short' }).replace('.', ''))}</small></span>
      <span class="pc-up-t"><b>${esc(ev.title)}</b><small>${ev.time ? 'ore ' + esc(ev.time) : ''}</small></span>
      <span class="pc-up-c">${coverBar(c)}</span></button>`;
  }).join('');

  const legend = '<div class="pc-legend"><span><i style="background:var(--ok)"></i>Completo</span><span><i style="background:var(--warn-c)"></i>Da confermare</span><span><i style="background:var(--danger-c)"></i>Posti scoperti</span></div>';
  return `
    ${phead('Calendario', monthName.charAt(0).toUpperCase() + monthName.slice(1), `${plural(monthEvents.length, 'evento', 'eventi')} nel mese${monthOpen ? ' · ' + plural(monthOpen, 'posto da coprire', 'posti da coprire') : ''}`, legend)}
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
          .sort((a, b) => a.name.localeCompare(b.name)).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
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
            <span class="pc-seg">
              <button type="button" class="${a.presence === PRESENCE.PRESENTE ? 'on ok' : ''}" data-act="presence" data-id="${a.id}" data-value="presente">Presente</button>
              <button type="button" class="${a.presence === PRESENCE.ASSENTE ? 'on bad' : ''}" data-act="presence" data-id="${a.id}" data-value="assente">Assente</button>
            </span></div>`).join('') : '<p class="muted small">Nessun turno assegnato.</p>'}
      </div>`;
    }).join('');

    return `
      ${phead('Presenze', 'Chi c’era', 'Segna le presenze dei servizi passati e guarda il riepilogo')}
      <div class="kps pc-k3">
        <div class="kp rv"><small>Servizi passati</small><b data-count="${past.length}">${past.length}</b><span class="kp-s">${plural(pastAssign.length, 'turno', 'turni')} assegnati</span>${segs(marked.length, pastAssign.length, 'segnati')}</div>
        <div class="kp ${toMark ? 'warn' : 'good'} rv"><small>Da segnare</small><b data-count="${toMark}">${toMark}</b><span class="kp-s">${toMark ? 'presenze mancanti' : 'tutto segnato'}</span>${segs(toMark, pastAssign.length, 'da segnare')}</div>
        <div class="kp good rv"><small>Presenza media</small><b>${marked.length ? Math.round((present / marked.length) * 100) + '%' : '—'}</b><span class="kp-s">${present} su ${marked.length} segnati</span>${segs(present, marked.length, 'presenti')}</div>
      </div>
      <div class="grid2" style="margin-top:14px">
        <div class="card rv"><div class="card-h"><h3>Segna le presenze</h3><span class="muted small">${plural(past.length, 'evento', 'eventi')}</span></div>
          ${events ? `<div class="pc-mark">${events}</div>${past.length > 3 ? `<button type="button" class="cmore" data-cmore><span>Mostra tutti (${past.length})</span><span>Mostra meno</span></button>` : ''}` : empty('Nessun evento passato.')}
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
        <div class="row pc-person pc-tap ${u.active ? '' : 'off'}" style="--n:${n}" data-act="edit-user" data-id="${u.id}">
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
        return `<div class="row pc-tap" style="--n:${n}" data-act="edit-role" data-id="${r.id}"><span class="pc-swatch" style="--c:${esc(r.color)}"></span><span><b>${esc(r.name)}</b><br><small>${plural(k, 'persona', 'persone')}</small></span>
          <button type="button" class="btn sm pc-edit" data-act="edit-role" data-id="${r.id}">Modifica</button><span class="pc-chev">›</span></div>`;
      }).join('') || empty('Nessun ruolo: creane uno.')}</div></div>`;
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
          <label class="fld"><small>Password attuale</small><input type="password" name="old" required autocomplete="current-password"></label>
          <label class="fld"><small>Nuova password</small><input type="password" name="new" required minlength="4" autocomplete="new-password"></label>
          <div><button class="btn primary">Aggiorna password</button></div>
        </form>
        <div class="card rv"><div class="card-h"><h3>App</h3></div>
          <div class="pc-stack">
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
  const needs = ev?.needs || {};
  const rows = state.roles.map((r) => `<div class="pc-need">${roleTag(r)}<span class="pc-step"><button type="button" data-step="-1" aria-label="Meno">−</button><input type="number" min="0" max="20" name="need-${r.id}" value="${Number(needs[r.id] || 0)}" aria-label="Persone per ${esc(r.name)}"><button type="button" data-step="1" aria-label="Più">+</button></span></div>`).join('');
  const d = formDialog(ev ? 'Modifica evento' : 'Nuovo evento', `
    <label class="fld"><small>Titolo</small><input name="title" required value="${esc(ev?.title || 'Culto domenicale')}"></label>
    <div class="pc-two">
      <label class="fld"><small>Data</small><input type="date" name="date" required value="${esc(ev?.date || date || state.calDay || todayISO())}"></label>
      <label class="fld"><small>Ora</small><input type="time" name="time" value="${esc(ev?.time || '10:30')}"></label>
    </div>
    <label class="fld"><small>Note (facoltative)</small><input name="notes" value="${esc(ev?.notes || '')}" placeholder="Es. Santa Cena, battesimi…"></label>
    <fieldset><legend>Persone richieste per ruolo</legend><div class="pc-needs">${rows || '<small class="muted">Crea prima i ruoli in Gestione.</small>'}</div></fieldset>`,
  (f) => {
    const newNeeds = {};
    state.roles.forEach((r) => { const n = Number(f.get('need-' + r.id)); if (n > 0) newNeeds[r.id] = n; });
    const title = String(f.get('title') || '').trim();
    if (!title || !f.get('date')) throw new Error('Titolo e data sono obbligatori.');
    saveEventOpt({ id: ev?.id, title, date: f.get('date'), time: f.get('time') || '', notes: f.get('notes') || '', needs: newNeeds }, ev ? 'Evento aggiornato' : 'Evento creato');
  }, { extra: ev ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '' });
  const del = $('[data-del]', d);
  if (del) del.onclick = () => {
    if (!confirm(`Eliminare "${ev.title}" del ${fmtDate(ev.date)} e tutti i suoi turni?`)) return;
    d.remove();
    mutate(() => {
      state.events = state.events.filter((x) => x.id !== ev.id);
      state.assignments = state.assignments.filter((a) => a.eventId !== ev.id);
    }, () => api.deleteEvent(realId(ev.id)), 'Evento eliminato');
  };
}

function userDialog(u = null) {
  const roles = state.roles.map((r) => `<label class="pc-check"><input type="checkbox" name="role" value="${r.id}" ${(u?.roleIds || []).includes(r.id) ? 'checked' : ''}>${roleTag(r)}</label>`).join('');
  const d = formDialog(u ? 'Modifica account' : 'Nuovo account', `
    <label class="fld"><small>Nome e cognome</small><input name="name" required value="${esc(u?.name || '')}"></label>
    <div class="pc-two">
      <label class="fld"><small>Nome utente</small><input name="username" required autocapitalize="none" spellcheck="false" value="${esc(u?.username || '')}"></label>
      <label class="fld"><small>${u ? 'Nuova password (facoltativa)' : 'Password iniziale'}</small><input name="password" type="text" ${u ? '' : 'required'} minlength="4" autocomplete="off"></label>
    </div>
    <fieldset><legend>Ruoli</legend><div class="pc-checks">${roles || '<small class="muted">Nessun ruolo creato.</small>'}</div></fieldset>
    <label class="pc-check"><input type="checkbox" name="isAdmin" ${u?.isAdmin ? 'checked' : ''}>Amministratore (gestisce tutto)</label>
    ${u ? `<label class="pc-check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}>Account attivo</label>` : ''}`,
  (f) => {
    saveUserOpt({
      id: u?.id, name: String(f.get('name') || '').trim(), username: String(f.get('username') || '').trim().toLowerCase(), roleIds: f.getAll('role'),
      isAdmin: f.get('isAdmin') === 'on', active: u ? f.get('active') === 'on' : true,
    }, f.get('password') || undefined);
  }, { extra: (u && u.id !== state.me.id ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '') + (u ? '<button type="button" class="btn sm" data-avatar>Avatar</button>' : '') });
  const avb = $('[data-avatar]', d);
  if (avb) avb.onclick = () => { d.remove(); avatarDialog(u); };
  const del = $('[data-del]', d);
  if (del) del.onclick = () => {
    if (!confirm(`Eliminare l'account di ${u.name}? Verranno tolti anche i suoi turni.`)) return;
    d.remove();
    mutate(() => {
      state.users = state.users.filter((x) => x.id !== u.id);
      state.assignments = state.assignments.filter((a) => a.userId !== u.id);
    }, () => api.deleteUser(realId(u.id)), 'Account eliminato');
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
  if (del) del.onclick = () => {
    if (!confirm(`Eliminare il ruolo "${r.name}"? Verrà tolto da persone, eventi e turni.`)) return;
    d.remove();
    mutate(() => {
      state.roles = state.roles.filter((x) => x.id !== r.id);
      state.users.forEach((x) => { x.roleIds = (x.roleIds || []).filter((id) => id !== r.id); });
      state.events.forEach((e) => { if (e.needs) delete e.needs[r.id]; });
      state.assignments = state.assignments.filter((a) => a.roleId !== r.id);
    }, () => api.deleteRole(realId(r.id)), 'Ruolo eliminato');
  };
}

/* ---------- Azioni (subito sullo schermo, salvataggio in sottofondo) ---------- */

const mapNeeds = (needs) => Object.fromEntries(Object.entries(needs || {}).map(([k, v]) => [realId(k), v]));

function saveAssignmentOpt(change, okMsg) {
  const existing = change.id ? state.assignments.find((a) => a.id === change.id) : null;
  let next;
  mutate(() => {
    next = { ...(existing || {}), ...change, presence: change.presence ?? existing?.presence ?? '' };
    if (!next.id) next.id = tmpId();
    checkAssignment({ me: state.me, next, existing, event: eventById(next.eventId), assignments: state.assignments, today: todayISO() });
    if (existing) Object.assign(existing, next); else state.assignments.push(next);
  }, async () => {
    const payload = { ...next, id: existing ? realId(next.id) : undefined, eventId: realId(next.eventId), roleId: realId(next.roleId), userId: realId(next.userId) };
    const row = await api.saveAssignment(payload);
    return existing ? null : { tmp: next.id, id: row.id };
  }, okMsg);
}

function deleteAssignmentOpt(id) {
  const existing = state.assignments.find((a) => a.id === id);
  mutate(() => {
    checkAssignmentDelete({ me: state.me, existing, event: existing && eventById(existing.eventId), today: todayISO() });
    state.assignments = state.assignments.filter((a) => a.id !== id);
  }, () => api.deleteAssignment(realId(id)));
}

function saveEventOpt(ev, okMsg) {
  const isNew = !ev.id;
  const id = ev.id || tmpId();
  mutate(() => {
    const row = { ...ev, id };
    const e = state.events.find((x) => x.id === id);
    if (e) Object.assign(e, row); else state.events.push(row);
  }, async () => {
    const row = await api.saveEvent({ ...ev, id: isNew ? undefined : realId(id), needs: mapNeeds(ev.needs) });
    return isNew ? { tmp: id, id: row.id } : null;
  }, okMsg);
}

function saveUserOpt(u, password) {
  const isNew = !u.id;
  if (!u.name || !u.username) throw new Error('Nome e nome utente sono obbligatori.');
  if (state.users.some((x) => x.username === u.username && x.id !== u.id)) throw new Error('Nome utente già in uso.');
  if (isNew && !password) throw new Error('Imposta una password per il nuovo account.');
  if (password && String(password).length < 4) throw new Error('La password deve avere almeno 4 caratteri.');
  if (u.id === state.me.id && (!u.isAdmin || !u.active)) throw new Error('Non puoi togliere l\'accesso amministratore al tuo account.');
  const id = u.id || tmpId();
  mutate(() => {
    const row = { ...u, id };
    const x = state.users.find((y) => y.id === id);
    if (x) Object.assign(x, row); else state.users.push(row);
    if (id === state.me.id) Object.assign(state.me, row);
  }, async () => {
    const row = await api.saveUser({ ...u, id: isNew ? undefined : realId(id), roleIds: (u.roleIds || []).map(realId) }, password);
    return isNew ? { tmp: id, id: row.id } : null;
  }, isNew ? 'Account creato' : 'Account aggiornato');
}

function saveRoleOpt(r) {
  const isNew = !r.id;
  const id = r.id || tmpId();
  mutate(() => {
    const row = { ...r, id };
    const x = state.roles.find((y) => y.id === id);
    if (x) Object.assign(x, row); else state.roles.push(row);
  }, async () => {
    const row = await api.saveRole({ ...r, id: isNew ? undefined : realId(id) });
    return isNew ? { tmp: id, id: row.id } : null;
  }, isNew ? 'Ruolo creato' : 'Ruolo aggiornato');
}

/* ---------- Editor dell'avatar ---------- */

function saveAvatarOpt(u, code) {
  mutate(() => {
    const x = state.users.find((y) => y.id === u.id);
    if (x) x.avatar = code;
    if (u.id === state.me.id) state.me.avatar = code;
    paintMe();
  }, () => api.saveAvatar(realId(u.id), code), 'Avatar salvato');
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

const ACTIONS = {
  'set-status': (el) => saveAssignmentOpt({ id: el.dataset.id, status: el.dataset.status },
    el.dataset.status === STATUS.CONFERMATO ? 'Turno confermato, grazie!' : 'Segnato come non disponibile'),
  volunteer: (el) => saveAssignmentOpt({ eventId: el.dataset.event, roleId: el.dataset.role, userId: state.me.id, status: STATUS.CONFERMATO, presence: '' }, 'Grazie! Sei in turno'),
  unassign: (el) => deleteAssignmentOpt(el.dataset.id),
  presence: (el) => {
    const a = state.assignments.find((x) => x.id === el.dataset.id);
    saveAssignmentOpt({ id: a.id, presence: a.presence === el.dataset.value ? '' : el.dataset.value });
  },
  'new-event': (el) => eventDialog(null, el.dataset.date),
  'pick-day': (el) => {
    state.calDay = el.dataset.date;
    state.calMonth = el.dataset.date.slice(0, 7);
    render(true);
    if (matchMedia('(max-width: 999px)').matches) requestAnimationFrame(() => document.querySelector('.pc-dayside')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  },
  'cal-month': (el) => {
    const [y, m] = state.calMonth.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(el.dataset.step), 1);
    state.calMonth = toISODate(d).slice(0, 7);
    const t = todayISO();
    state.calDay = t.startsWith(state.calMonth) ? t : state.calMonth + '-01';
    render(true);
  },
  'open-day': (el) => {
    state.calDay = el.dataset.date;
    state.calMonth = el.dataset.date.slice(0, 7);
    go('calendario');
  },
  'my-shifts': () => go('miei'),
  'edit-event': (el) => eventDialog(eventById(el.dataset.id)),
  'new-user': () => userDialog(),
  'edit-user': (el) => userDialog(userById(el.dataset.id)),
  'edit-avatar': () => avatarDialog(state.me),
  'new-role': () => roleDialog(),
  'edit-role': (el) => roleDialog(roleById(el.dataset.id)),
  'reset-demo': async () => {
    if (!confirm('Ripristinare i dati di prova? Le modifiche fatte in questo browser andranno perse.')) return;
    await queue;
    clearCache();
    await api.resetDemo();
    state.me = null;
    renderLogin();
  },
  logout: async () => {
    await queue;
    clearCache();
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

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.act === 'assign' && el.value) {
    const name = userById(el.value)?.name;
    saveAssignmentOpt({ eventId: el.dataset.event, roleId: el.dataset.role, userId: el.value, status: STATUS.ASSEGNATO, presence: '' }, `${name} assegnato al turno`);
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'pw-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api.changePassword(f.get('old'), f.get('new'));
    e.target.reset();
    KIT.toast('Password aggiornata');
  } catch (ex) {
    KIT.toast(ex.message, true);
  }
});

start();
