import { CONFIG } from './config.js';
import { createApi } from './data/index.js';
import { STATUS, PRESENCE } from './data/rules.js';
import { esc, fmtDate, todayISO, initials } from './util.js';

const api = createApi();
const state = { me: null, users: [], roles: [], events: [], assignments: [], showPast: false };
const $ = (sel, root = document) => root.querySelector(sel);

/* ---------- Avvio ---------- */

async function start() {
  const minSplash = new Promise((r) => setTimeout(r, CONFIG.splashMs));
  try {
    await api.init();
    state.me = await api.me();
    if (state.me) await refresh(false);
  } catch (err) {
    toast(err.message, true);
  }
  await minSplash;
  hideSplash();
  state.me ? render() : renderLogin();
}

function hideSplash() {
  const splash = $('#splash');
  splash.classList.add('hide');
  setTimeout(() => splash.remove(), 500);
}

async function refresh(draw = true) {
  const data = await api.loadAll();
  Object.assign(state, data);
  const fresh = state.users.find((u) => u.id === state.me.id);
  if (fresh) state.me = { ...state.me, ...fresh };
  if (draw) render();
}

/* ---------- Utilità dati ---------- */

const roleById = (id) => state.roles.find((r) => r.id === id);
const userById = (id) => state.users.find((u) => u.id === id);
const eventById = (id) => state.events.find((e) => e.id === id);
const isPast = (ev) => ev.date < todayISO();
const sortEvents = (list, desc = false) => [...list].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) * (desc ? -1 : 1));
const slotsOf = (ev, roleId) => state.assignments.filter((a) => a.eventId === ev.id && a.roleId === roleId);
const activeCount = (list) => list.filter((a) => a.status !== STATUS.RIFIUTATO).length;

function roleTag(role) {
  if (!role) return '';
  return `<span class="role-tag" style="--c:${esc(role.color)}">${esc(role.name)}</span>`;
}
const statusLabel = { assegnato: 'Da confermare', confermato: 'Confermato', rifiutato: 'Non disponibile' };

/* ---------- Navigazione ---------- */

const ROUTES = [
  { id: 'turni', label: 'I miei turni', icon: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z' },
  { id: 'calendario', label: 'Calendario', icon: 'M4 6h16M4 12h16M4 18h10' },
  { id: 'presenze', label: 'Presenze', icon: 'M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11', admin: true },
  { id: 'persone', label: 'Persone', icon: 'M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75', admin: true },
  { id: 'ruoli', label: 'Ruoli', icon: 'M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L2 12V2h10l8.6 8.6a2 2 0 010 2.8zM7 7h.01', admin: true },
  { id: 'profilo', label: 'Profilo', icon: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z' },
];

const currentRoute = () => {
  const id = location.hash.replace('#/', '') || 'turni';
  const r = ROUTES.find((x) => x.id === id && (!x.admin || state.me?.isAdmin));
  return r ? r.id : 'turni';
};

const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

function render() {
  const route = currentRoute();
  const nav = ROUTES.filter((r) => !r.admin || state.me.isAdmin)
    .map((r) => `<a href="#/${r.id}" class="${r.id === route ? 'active' : ''}">${icon(r.icon)}<span>${r.label}</span></a>`).join('');
  $('#app').innerHTML = `
    <div class="shell">
      <header class="topbar">
        <img src="assets/logo.svg" alt="" class="topbar-logo">
        <strong>${esc(CONFIG.appName)}</strong>
        ${api.mode === 'local' ? '<span class="demo-badge">Demo</span>' : ''}
        <span class="avatar" title="${esc(state.me.name)}">${esc(initials(state.me.name))}</span>
      </header>
      <nav class="nav">${nav}</nav>
      <main id="view" class="view">${VIEWS[route]()}</main>
    </div>`;
}

window.addEventListener('hashchange', () => state.me && render());

/* ---------- Login ---------- */

function renderLogin() {
  $('#app').innerHTML = `
    <div class="login">
      <form class="card login-card" id="login-form">
        <img src="assets/logo.svg" alt="Logo della chiesa" class="login-logo">
        <h1>${esc(CONFIG.appName)}</h1>
        <p class="muted">Accedi per vedere i tuoi turni</p>
        <label>Nome utente<input name="username" autocomplete="username" required autocapitalize="none"></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
        <p class="error" hidden></p>
        <button class="btn primary block">Accedi</button>
        ${api.mode === 'local' ? '<p class="hint">Modalità demo: amministratore <b>admin</b> / <b>admin</b>, utenti <b>marco</b>, <b>giulia</b>, <b>luca</b>, <b>sara</b> con password <b>demo</b>.</p>' : ''}
      </form>
    </div>`;
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = $('.error', e.target);
    try {
      state.me = await api.login(f.get('username'), f.get('password'));
      await refresh(false);
      location.hash = '#/turni';
      render();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
}

/* ---------- Viste ---------- */

const VIEWS = {
  turni() {
    const mine = state.assignments.filter((a) => a.userId === state.me.id)
      .map((a) => ({ a, ev: eventById(a.eventId) }))
      .filter((x) => x.ev && !isPast(x.ev))
      .sort((x, y) => (x.ev.date + x.ev.time).localeCompare(y.ev.date + y.ev.time));

    const open = [];
    sortEvents(state.events.filter((e) => !isPast(e))).forEach((ev) => {
      (state.me.roleIds || []).forEach((rid) => {
        const need = Number(ev.needs?.[rid] || 0);
        const slots = slotsOf(ev, rid);
        if (need && activeCount(slots) < need && !slots.some((a) => a.userId === state.me.id)) open.push({ ev, rid, free: need - activeCount(slots) });
      });
    });

    const mineHtml = mine.length ? mine.map(({ a, ev }) => `
      <article class="card shift ${a.status}">
        <div class="shift-date"><span>${esc(fmtDate(ev.date, { day: 'numeric' }))}</span><small>${esc(fmtDate(ev.date, { month: 'short' }))}</small></div>
        <div class="shift-body">
          <h3>${esc(ev.title)}</h3>
          <p class="muted">${esc(fmtDate(ev.date))}${ev.time ? ' · ore ' + esc(ev.time) : ''}</p>
          ${roleTag(roleById(a.roleId))} <span class="status ${a.status}">${statusLabel[a.status]}</span>
        </div>
        <div class="shift-actions">
          ${a.status !== STATUS.CONFERMATO ? `<button class="btn primary sm" data-action="set-status" data-id="${a.id}" data-status="confermato">Confermo</button>` : ''}
          ${a.status !== STATUS.RIFIUTATO ? `<button class="btn ghost sm" data-action="set-status" data-id="${a.id}" data-status="rifiutato">Non posso</button>` : ''}
        </div>
      </article>`).join('') : '<p class="empty">Nessun turno in programma.</p>';

    const openHtml = open.length ? open.map(({ ev, rid, free }) => `
      <article class="card row">
        <div>
          <strong>${esc(ev.title)}</strong> <span class="muted">· ${esc(fmtDate(ev.date))}${ev.time ? ' · ' + esc(ev.time) : ''}</span><br>
          ${roleTag(roleById(rid))} <small class="muted">${free} ${free === 1 ? 'posto libero' : 'posti liberi'}</small>
        </div>
        <button class="btn sm" data-action="volunteer" data-event="${ev.id}" data-role="${rid}">Mi offro</button>
      </article>`).join('') : '<p class="empty">Tutti i turni dei tuoi ruoli sono coperti.</p>';

    return `
      <h1>Ciao ${esc(state.me.name.split(' ')[0])}</h1>
      <section><h2>I miei prossimi turni</h2>${mineHtml}</section>
      <section><h2>Turni da coprire nei tuoi ruoli</h2>${openHtml}</section>`;
  },

  calendario() {
    const list = sortEvents(state.events.filter((e) => state.showPast || !isPast(e)), state.showPast);
    const admin = state.me.isAdmin;
    const cards = list.map((ev) => {
      const roles = Object.keys(ev.needs || {}).filter((rid) => roleById(rid) && Number(ev.needs[rid]) > 0);
      const slotsHtml = roles.map((rid) => {
        const need = Number(ev.needs[rid]);
        const slots = slotsOf(ev, rid);
        const chips = slots.map((a) => {
          const u = userById(a.userId);
          const canRemove = (admin || a.userId === state.me.id) && (admin || !isPast(ev));
          return `<span class="chip ${a.status}" title="${statusLabel[a.status]}">${esc(u ? u.name : 'Utente rimosso')}${a.presence ? ` <em>${a.presence === 'presente' ? '✓' : '✗'}</em>` : ''}${canRemove ? `<button aria-label="Togli" data-action="unassign" data-id="${a.id}">×</button>` : ''}</span>`;
        }).join('');
        let add = '';
        if (activeCount(slots) < need) {
          if (admin) {
            const taken = new Set(slots.map((a) => a.userId));
            const options = state.users.filter((u) => u.active && (u.roleIds || []).includes(rid) && !taken.has(u.id))
              .map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
            add = options ? `<select data-action="assign" data-event="${ev.id}" data-role="${rid}"><option value="">+ Assegna…</option>${options}</select>` : '<small class="muted">Nessuno disponibile con questo ruolo</small>';
          } else if (!isPast(ev) && (state.me.roleIds || []).includes(rid) && !slots.some((a) => a.userId === state.me.id)) {
            add = `<button class="btn sm" data-action="volunteer" data-event="${ev.id}" data-role="${rid}">Mi offro</button>`;
          }
        }
        const full = activeCount(slots) >= need;
        return `<li><div class="slot-head">${roleTag(roleById(rid))}<small class="${full ? 'ok' : 'warn'}">${activeCount(slots)}/${need}</small></div><div class="slot-people">${chips}${add}</div></li>`;
      }).join('');
      return `
        <article class="card event ${isPast(ev) ? 'past' : ''}">
          <header>
            <div><h3>${esc(ev.title)}</h3><p class="muted">${esc(fmtDate(ev.date))}${ev.time ? ' · ore ' + esc(ev.time) : ''}</p></div>
            ${admin ? `<div class="actions"><button class="btn ghost sm" data-action="edit-event" data-id="${ev.id}">Modifica</button><button class="btn ghost sm danger" data-action="delete-event" data-id="${ev.id}">Elimina</button></div>` : ''}
          </header>
          ${ev.notes ? `<p class="notes">${esc(ev.notes)}</p>` : ''}
          <ul class="slots">${slotsHtml || '<li class="muted">Nessun ruolo richiesto.</li>'}</ul>
        </article>`;
    }).join('');
    return `
      <div class="view-head">
        <h1>Calendario turni</h1>
        <div class="actions">
          <label class="switch"><input type="checkbox" data-action="toggle-past" ${state.showPast ? 'checked' : ''}> Mostra passati</label>
          ${admin ? '<button class="btn primary" data-action="new-event">+ Nuovo evento</button>' : ''}
        </div>
      </div>
      ${cards || '<p class="empty">Nessun evento in calendario.</p>'}`;
  },

  presenze() {
    const past = sortEvents(state.events.filter(isPast), true);
    const pastIds = new Set(past.map((e) => e.id));
    const rows = state.users.filter((u) => u.active).map((u) => {
      const list = state.assignments.filter((a) => a.userId === u.id && pastIds.has(a.eventId) && a.status !== STATUS.RIFIUTATO);
      const pres = list.filter((a) => a.presence === PRESENCE.PRESENTE).length;
      const abs = list.filter((a) => a.presence === PRESENCE.ASSENTE).length;
      const marked = pres + abs;
      return { u, total: list.length, pres, abs, pct: marked ? Math.round((pres / marked) * 100) : null };
    }).sort((a, b) => b.total - a.total || a.u.name.localeCompare(b.u.name));

    const table = `
      <div class="card table-wrap"><table>
        <thead><tr><th>Persona</th><th>Turni</th><th>Presente</th><th>Assente</th><th>Presenza</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(r.u.name)}</td><td>${r.total}</td><td>${r.pres}</td><td>${r.abs}</td><td>${r.pct === null ? '—' : `<span class="bar"><span style="width:${r.pct}%"></span></span> ${r.pct}%`}</td></tr>`).join('')}</tbody>
      </table></div>`;

    const events = past.map((ev) => {
      const list = state.assignments.filter((a) => a.eventId === ev.id && a.status !== STATUS.RIFIUTATO);
      return `
        <article class="card">
          <h3>${esc(ev.title)} <span class="muted">· ${esc(fmtDate(ev.date))}</span></h3>
          ${list.length ? `<ul class="presence-list">${list.map((a) => `
            <li>
              <span>${esc(userById(a.userId)?.name || 'Utente rimosso')} ${roleTag(roleById(a.roleId))}</span>
              <span class="seg">
                <button class="${a.presence === 'presente' ? 'on ok' : ''}" data-action="presence" data-id="${a.id}" data-value="presente">Presente</button>
                <button class="${a.presence === 'assente' ? 'on ko' : ''}" data-action="presence" data-id="${a.id}" data-value="assente">Assente</button>
              </span>
            </li>`).join('')}</ul>` : '<p class="muted">Nessun turno assegnato.</p>'}
        </article>`;
    }).join('');

    return `
      <h1>Presenze</h1>
      <section><h2>Riepilogo</h2>${table}</section>
      <section><h2>Segna le presenze</h2>${events || '<p class="empty">Nessun evento passato.</p>'}</section>`;
  },

  persone() {
    const users = [...state.users].sort((a, b) => a.name.localeCompare(b.name));
    return `
      <div class="view-head"><h1>Persone</h1><button class="btn primary" data-action="new-user">+ Nuovo account</button></div>
      <div class="grid">${users.map((u) => `
        <article class="card person ${u.active ? '' : 'inactive'}">
          <span class="avatar lg">${esc(initials(u.name))}</span>
          <div>
            <h3>${esc(u.name)} ${u.isAdmin ? '<span class="badge">Admin</span>' : ''} ${u.active ? '' : '<span class="badge muted">Disattivato</span>'}</h3>
            <p class="muted">@${esc(u.username)}</p>
            <div class="tags">${(u.roleIds || []).map((r) => roleTag(roleById(r))).join('') || '<small class="muted">Nessun ruolo</small>'}</div>
          </div>
          <button class="btn ghost sm" data-action="edit-user" data-id="${u.id}">Modifica</button>
        </article>`).join('')}
      </div>`;
  },

  ruoli() {
    return `
      <div class="view-head"><h1>Ruoli</h1><button class="btn primary" data-action="new-role">+ Nuovo ruolo</button></div>
      <div class="card"><ul class="role-list">${state.roles.map((r) => {
        const n = state.users.filter((u) => (u.roleIds || []).includes(r.id)).length;
        return `<li>${roleTag(r)} <small class="muted">${n} ${n === 1 ? 'persona' : 'persone'}</small>
          <span class="actions"><button class="btn ghost sm" data-action="edit-role" data-id="${r.id}">Modifica</button><button class="btn ghost sm danger" data-action="delete-role" data-id="${r.id}">Elimina</button></span></li>`;
      }).join('')}</ul></div>`;
  },

  profilo() {
    return `
      <h1>Profilo</h1>
      <article class="card person">
        <span class="avatar lg">${esc(initials(state.me.name))}</span>
        <div>
          <h3>${esc(state.me.name)} ${state.me.isAdmin ? '<span class="badge">Admin</span>' : ''}</h3>
          <div class="tags">${(state.me.roleIds || []).map((r) => roleTag(roleById(r))).join('') || '<small class="muted">Nessun ruolo</small>'}</div>
        </div>
      </article>
      <section><h2>Cambia password</h2>
        <form class="card form" id="pw-form">
          <label>Password attuale<input type="password" name="old" required autocomplete="current-password"></label>
          <label>Nuova password<input type="password" name="new" required minlength="4" autocomplete="new-password"></label>
          <button class="btn primary">Aggiorna password</button>
        </form>
      </section>
      <section><h2>App</h2>
        <div class="card stack">
          <button class="btn" data-action="install" ${installPrompt ? '' : 'hidden'}>Installa l'app su questo dispositivo</button>
          <p class="muted small" ${installPrompt ? 'hidden' : ''}>Per installare l'app: su iPhone tocca <b>Condividi → Aggiungi alla schermata Home</b>; su Android e PC usa <b>Installa app</b> nel menu del browser.</p>
          ${api.mode === 'local' ? `<p class="muted small">Modalità demo: i dati restano solo in questo browser.</p>${state.me.isAdmin ? '<button class="btn ghost" data-action="reset-demo">Ripristina dati di prova</button>' : ''}` : ''}
          <button class="btn danger" data-action="logout">Esci</button>
        </div>
      </section>`;
  },
};

/* ---------- Dialoghi ---------- */

function openDialog(title, body, onSubmit, { submitLabel = 'Salva', extra = '' } = {}) {
  const dlg = $('#dialog');
  dlg.innerHTML = `
    <form class="form">
      <h2>${esc(title)}</h2>
      ${body}
      <p class="error" hidden></p>
      <footer>${extra}<span class="spacer"></span><button type="button" class="btn ghost" data-close>Annulla</button><button class="btn primary">${esc(submitLabel)}</button></footer>
    </form>`;
  const form = $('form', dlg);
  $('[data-close]', dlg).onclick = () => dlg.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = $('.error', form);
    try {
      await onSubmit(new FormData(form), form);
      dlg.close();
      await refresh();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  };
  dlg.showModal();
  return dlg;
}

function eventDialog(ev = null) {
  const needs = ev?.needs || {};
  const rolesHtml = state.roles.map((r) => `
    <label class="need">${roleTag(r)}<input type="number" min="0" max="20" name="need-${r.id}" value="${Number(needs[r.id] || 0)}"></label>`).join('');
  openDialog(ev ? 'Modifica evento' : 'Nuovo evento', `
    <label>Titolo<input name="title" required value="${esc(ev?.title || 'Culto domenicale')}"></label>
    <div class="two">
      <label>Data<input type="date" name="date" required value="${esc(ev?.date || todayISO())}"></label>
      <label>Ora<input type="time" name="time" value="${esc(ev?.time || '10:30')}"></label>
    </div>
    <label>Note<input name="notes" value="${esc(ev?.notes || '')}"></label>
    <fieldset><legend>Persone richieste per ruolo</legend>${rolesHtml}</fieldset>`,
  async (f) => {
    const newNeeds = {};
    state.roles.forEach((r) => { const n = Number(f.get('need-' + r.id)); if (n > 0) newNeeds[r.id] = n; });
    await api.saveEvent({ id: ev?.id, title: f.get('title'), date: f.get('date'), time: f.get('time'), notes: f.get('notes'), needs: newNeeds });
  });
}

function userDialog(u = null) {
  const roles = state.roles.map((r) => `<label class="check"><input type="checkbox" name="role" value="${r.id}" ${(u?.roleIds || []).includes(r.id) ? 'checked' : ''}> ${roleTag(r)}</label>`).join('');
  const dlg = openDialog(u ? 'Modifica account' : 'Nuovo account', `
    <label>Nome e cognome<input name="name" required value="${esc(u?.name || '')}"></label>
    <label>Nome utente<input name="username" required autocapitalize="none" value="${esc(u?.username || '')}"></label>
    <label>${u ? 'Nuova password (lascia vuoto per non cambiarla)' : 'Password iniziale'}<input name="password" type="text" ${u ? '' : 'required'} minlength="4" autocomplete="off"></label>
    <fieldset><legend>Ruoli</legend><div class="checks">${roles}</div></fieldset>
    <label class="check"><input type="checkbox" name="isAdmin" ${u?.isAdmin ? 'checked' : ''}> Amministratore (può gestire tutto)</label>
    ${u ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account attivo</label>` : ''}`,
  async (f) => {
    await api.saveUser({
      id: u?.id, name: f.get('name'), username: f.get('username'),
      roleIds: f.getAll('role'), isAdmin: f.get('isAdmin') === 'on', active: u ? f.get('active') === 'on' : true,
    }, f.get('password') || undefined);
  }, { extra: u && u.id !== state.me.id ? `<button type="button" class="btn ghost danger" data-del-user="${u.id}">Elimina</button>` : '' });
  const del = $('[data-del-user]', dlg);
  if (del) del.onclick = async () => {
    if (!confirm(`Eliminare l'account di ${u.name}? Verranno tolti anche i suoi turni.`)) return;
    await run(() => api.deleteUser(u.id));
    dlg.close();
  };
}

function roleDialog(r = null) {
  openDialog(r ? 'Modifica ruolo' : 'Nuovo ruolo', `
    <label>Nome del ruolo<input name="name" required value="${esc(r?.name || '')}" placeholder="Es. Postazione mixer"></label>
    <label>Colore<input type="color" name="color" value="${esc(r?.color || '#3b6fd8')}"></label>`,
  async (f) => { await api.saveRole({ id: r?.id, name: f.get('name'), color: f.get('color') }); });
}

/* ---------- Azioni ---------- */

async function run(fn) {
  try {
    await fn();
    await refresh();
  } catch (ex) {
    toast(ex.message, true);
  }
}

const ACTIONS = {
  'set-status': (el) => run(() => api.saveAssignment({ ...state.assignments.find((a) => a.id === el.dataset.id), status: el.dataset.status })),
  volunteer: (el) => run(() => api.saveAssignment({ eventId: el.dataset.event, roleId: el.dataset.role, userId: state.me.id, status: STATUS.CONFERMATO, presence: '' })),
  unassign: (el) => run(() => api.deleteAssignment(el.dataset.id)),
  presence: (el) => {
    const a = state.assignments.find((x) => x.id === el.dataset.id);
    return run(() => api.saveAssignment({ ...a, presence: a.presence === el.dataset.value ? '' : el.dataset.value }));
  },
  'new-event': () => eventDialog(),
  'edit-event': (el) => eventDialog(eventById(el.dataset.id)),
  'delete-event': (el) => {
    const ev = eventById(el.dataset.id);
    if (confirm(`Eliminare "${ev.title}" del ${fmtDate(ev.date)} e tutti i suoi turni?`)) run(() => api.deleteEvent(ev.id));
  },
  'new-user': () => userDialog(),
  'edit-user': (el) => userDialog(userById(el.dataset.id)),
  'new-role': () => roleDialog(),
  'edit-role': (el) => roleDialog(roleById(el.dataset.id)),
  'delete-role': (el) => {
    const r = roleById(el.dataset.id);
    if (confirm(`Eliminare il ruolo "${r.name}"? Verrà tolto da persone, eventi e turni.`)) run(() => api.deleteRole(r.id));
  },
  install: async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    render();
  },
  'reset-demo': async () => {
    if (!confirm('Ripristinare i dati di prova? Tutte le modifiche fatte in questo browser andranno perse.')) return;
    await api.resetDemo();
    state.me = null;
    renderLogin();
  },
  logout: async () => {
    await api.logout();
    state.me = null;
    renderLogin();
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  const fn = ACTIONS[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.action === 'assign' && el.value) {
    run(() => api.saveAssignment({ eventId: el.dataset.event, roleId: el.dataset.role, userId: el.value, status: STATUS.ASSEGNATO, presence: '' }));
  } else if (el.dataset.action === 'toggle-past') {
    state.showPast = el.checked;
    render();
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'pw-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api.changePassword(f.get('old'), f.get('new'));
    e.target.reset();
    toast('Password aggiornata.');
  } catch (ex) {
    toast(ex.message, true);
  }
});

function toast(msg, isError = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (isError ? ' error' : '');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

/* ---------- Installazione PWA ---------- */

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  if (state.me && currentRoute() === 'profilo') render();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

start();
