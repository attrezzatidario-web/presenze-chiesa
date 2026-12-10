import { CONFIG } from './config.js';
import { createApi } from './data/index.js';
import { STATUS, PRESENCE, checkAssignment, checkAssignmentDelete } from './data/rules.js';
import { esc, fmtDate, todayISO, initials } from './util.js';

// Grafica e movimento: kit/kit.js (window.KIT), caricato prima di questo file.
const KIT = window.KIT;
const { words, bars, segs } = KIT;
const api = createApi();
const state = { me: null, users: [], roles: [], events: [], assignments: [], showPast: false };
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#app');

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
    await new Promise((r) => setTimeout(r, Math.min(CONFIG.splashMs, 700)));
    hideSplash();
    showApp();
    sync();
  } else {
    const minSplash = new Promise((r) => setTimeout(r, CONFIG.splashMs));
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

function hideSplash() {
  const splash = $('#splash');
  if (!splash) return;
  splash.classList.add('out');
  setTimeout(() => splash.remove(), 600);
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
  { id: 'turni', label: 'Turni' },
  { id: 'calendario', label: 'Calendario' },
  { id: 'presenze', label: 'Presenze', admin: true },
  { id: 'gestione', label: 'Gestione', admin: true },
];
const ORDER = ['turni', 'calendario', 'presenze', 'gestione', 'persone', 'ruoli', 'profilo'];
const ADMIN_ONLY = ['presenze', 'gestione', 'persone', 'ruoli'];
const NAV_OF = { persone: 'gestione', ruoli: 'gestione' };
let current = '';

function routeFromHash() {
  const id = location.hash.replace('#/', '') || 'turni';
  if (!ORDER.includes(id) || (ADMIN_ONLY.includes(id) && !state.me?.isAdmin)) return 'turni';
  return id;
}

function showApp() {
  $('#topbar').hidden = false;
  $('#me-ini').textContent = initials(state.me.name);
  $('#nav').innerHTML = NAV.filter((n) => !n.admin || state.me.isAdmin)
    .map((n, i) => `<button type="button" class="nav-tab" data-go="${n.id}" style="--i:${i}">${n.label}</button>`).join('');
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
  },

  calendario() {
    const admin = state.me.isAdmin;
    const upcoming = state.events.filter((e) => !isPast(e));
    const list = state.showPast ? sortEvents(state.events.filter(isPast), true) : sortEvents(upcoming);
    const free = upcoming.reduce((s, ev) => s + openSlots(ev), 0);

    const cards = list.map((ev, n) => {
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
    }).join('');

    const acts = `<div class="pc-acts">
        <button type="button" class="chip-f ${state.showPast ? '' : 'on'}" data-act="show-past" data-v="0">Prossimi</button>
        <button type="button" class="chip-f ${state.showPast ? 'on' : ''}" data-act="show-past" data-v="1">Passati</button>
        ${admin ? '<button type="button" class="btn white" data-act="new-event">+ Nuovo evento</button>' : ''}
      </div>
      <div class="pc-legend"><span><i style="background:var(--ok)"></i>Confermato</span><span><i style="background:var(--warn-c)"></i>Da confermare</span><span><i style="background:var(--faint)"></i>Non disponibile</span></div>`;
    return `
      ${phead('Calendario', state.showPast ? 'Servizi passati' : 'Turni in programma', state.showPast ? plural(list.length, 'evento', 'eventi') : `${plural(upcoming.length, 'evento', 'eventi')} · ${free ? plural(free, 'posto da coprire', 'posti da coprire') : 'tutti i posti coperti'}`, acts)}
      ${list.length ? `<div class="pc-events">${cards}</div>` : `<div class="card">${empty(state.showPast ? 'Nessun evento passato.' : 'Nessun evento in calendario.')}</div>`}`;
  },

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
        <div class="tiles">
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
          <span class="pc-av">${esc(initials(u.name))}</span>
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
      <div class="grid2">
        <div class="card rv">
          <div class="pc-me-card"><span class="pc-av lg">${esc(initials(me.name))}</span>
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

function eventDialog(ev = null) {
  const needs = ev?.needs || {};
  const rows = state.roles.map((r) => `<div class="pc-need">${roleTag(r)}<span class="pc-step"><button type="button" data-step="-1" aria-label="Meno">−</button><input type="number" min="0" max="20" name="need-${r.id}" value="${Number(needs[r.id] || 0)}" aria-label="Persone per ${esc(r.name)}"><button type="button" data-step="1" aria-label="Più">+</button></span></div>`).join('');
  const d = formDialog(ev ? 'Modifica evento' : 'Nuovo evento', `
    <label class="fld"><small>Titolo</small><input name="title" required value="${esc(ev?.title || 'Culto domenicale')}"></label>
    <div class="pc-two">
      <label class="fld"><small>Data</small><input type="date" name="date" required value="${esc(ev?.date || todayISO())}"></label>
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
  }, { extra: u && u.id !== state.me.id ? '<button type="button" class="btn sm danger pc-left" data-del>Elimina</button>' : '' });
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

const ACTIONS = {
  'set-status': (el) => saveAssignmentOpt({ id: el.dataset.id, status: el.dataset.status },
    el.dataset.status === STATUS.CONFERMATO ? 'Turno confermato, grazie!' : 'Segnato come non disponibile'),
  volunteer: (el) => saveAssignmentOpt({ eventId: el.dataset.event, roleId: el.dataset.role, userId: state.me.id, status: STATUS.CONFERMATO, presence: '' }, 'Grazie! Sei in turno'),
  unassign: (el) => deleteAssignmentOpt(el.dataset.id),
  presence: (el) => {
    const a = state.assignments.find((x) => x.id === el.dataset.id);
    saveAssignmentOpt({ id: a.id, presence: a.presence === el.dataset.value ? '' : el.dataset.value });
  },
  'show-past': (el) => { state.showPast = el.dataset.v === '1'; render(true); },
  'new-event': () => eventDialog(),
  'edit-event': (el) => eventDialog(eventById(el.dataset.id)),
  'new-user': () => userDialog(),
  'edit-user': (el) => userDialog(userById(el.dataset.id)),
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
