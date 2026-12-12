// Livello dati "di prova": tutto in localStorage nel browser.
// Ha la stessa interfaccia di sheets.js, così si può cambiare backend da config.js.
import { uid, hashPassword, todayISO, addDays, nextWeekday } from '../util.js';
import { checkAssignment, checkAssignmentDelete, STATUS, PRESENCE, MIN_PASSWORD } from './rules.js';

const DB_KEY = 'presenze.db.v1';
const SESSION_KEY = 'presenze.local.session';

const read = () => JSON.parse(localStorage.getItem(DB_KEY) || 'null');
const write = (db) => { db.stamp = String(Date.now()); localStorage.setItem(DB_KEY, JSON.stringify(db)); };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fails = {};

function publicUser(u) {
  const { salt, passwordHash, ...rest } = u;
  return rest;
}

async function makeUser(name, username, password, isAdmin, roleIds) {
  const salt = uid();
  return { id: uid(), name, username, salt, passwordHash: await hashPassword(password, salt), isAdmin, roleIds, active: true };
}

async function seed() {
  const roles = [
    { id: 'r-mixer', name: 'Mixer audio', color: '#3b6fd8' },
    { id: 'r-video', name: 'Video / regia', color: '#d0443e' },
    { id: 'r-testi', name: 'Proiezione testi', color: '#2f9e6a' },
    { id: 'r-acc', name: 'Accoglienza', color: '#d98a1c' },
  ];
  const all = roles.map((r) => r.id);
  const admin = await makeUser('Amministratore', 'admin', 'admin', true, all);
  const marco = await makeUser('Marco Rossi', 'marco', 'demo', false, ['r-mixer', 'r-video']);
  const giulia = await makeUser('Giulia Bianchi', 'giulia', 'demo', false, ['r-testi', 'r-acc']);
  const luca = await makeUser('Luca Verdi', 'luca', 'demo', false, ['r-video', 'r-testi']);
  const sara = await makeUser('Sara Neri', 'sara', 'demo', false, ['r-mixer', 'r-acc']);
  const users = [admin, marco, giulia, luca, sara];

  const sunday = nextWeekday(0);
  const culto = { 'r-mixer': 1, 'r-video': 2, 'r-testi': 1, 'r-acc': 2 };
  const events = [
    { id: uid(), title: 'Culto domenicale', date: addDays(sunday, -14), time: '10:30', notes: '', needs: culto },
    { id: uid(), title: 'Culto domenicale', date: addDays(sunday, -7), time: '10:30', notes: '', needs: culto },
    { id: uid(), title: 'Culto domenicale', date: sunday, time: '10:30', notes: 'Santa Cena', needs: culto },
    { id: uid(), title: 'Studio biblico', date: nextWeekday(3, addDays(sunday, 1)), time: '20:30', notes: '', needs: { 'r-mixer': 1, 'r-testi': 1 } },
    { id: uid(), title: 'Culto domenicale', date: addDays(sunday, 7), time: '10:30', notes: '', needs: culto },
  ];
  const A = (ev, roleId, user, status, presence = '') => ({ id: uid(), eventId: ev.id, roleId, userId: user.id, status, presence });
  const [p1, p2, e1, e2] = events;
  const assignments = [
    A(p1, 'r-mixer', marco, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(p1, 'r-video', luca, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(p1, 'r-testi', giulia, STATUS.CONFERMATO, PRESENCE.ASSENTE),
    A(p1, 'r-acc', sara, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(p2, 'r-mixer', sara, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(p2, 'r-video', marco, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(p2, 'r-testi', luca, STATUS.CONFERMATO, PRESENCE.PRESENTE),
    A(e1, 'r-mixer', marco, STATUS.ASSEGNATO),
    A(e1, 'r-video', luca, STATUS.CONFERMATO),
    A(e1, 'r-testi', giulia, STATUS.ASSEGNATO),
    A(e2, 'r-mixer', sara, STATUS.ASSEGNATO),
  ];
  const db = { users, roles, events, assignments, away: [], sessions: {}, stamp: String(Date.now()) };
  write(db);
  return db;
}

export function createLocalAdapter() {
  const db = () => read();

  function currentUser(d = db()) {
    const token = localStorage.getItem(SESSION_KEY);
    const userId = token && d.sessions[token];
    const u = userId && d.users.find((x) => x.id === userId && x.active);
    return u || null;
  }
  function requireUser(d) {
    const u = currentUser(d);
    if (!u) throw new Error('Sessione scaduta, accedi di nuovo.');
    return u;
  }
  function requireAdmin(d) {
    const u = requireUser(d);
    if (!u.isAdmin) throw new Error('Serve un account amministratore.');
    return u;
  }

  return {
    mode: 'local',

    async init() {
      if (!read()) await seed();
    },

    async resetDemo() {
      localStorage.removeItem(DB_KEY);
      localStorage.removeItem(SESSION_KEY);
      await seed();
    },

    async login(username, password) {
      const d = db();
      const name = String(username).trim().toLowerCase();
      const f = fails[name] || { n: 0, until: 0 };
      if (f.n >= 5 && Date.now() < f.until) throw new Error('Troppi tentativi sbagliati: riprova tra 15 minuti.');
      const u = d.users.find((x) => x.username.toLowerCase() === name);
      if (!u || !u.active || (await hashPassword(password, u.salt)) !== u.passwordHash) {
        fails[name] = { n: f.n + 1, until: Date.now() + 15 * 60000 };
        throw new Error('Nome utente o password non corretti.');
      }
      delete fails[name];
      if (String(password).length < MIN_PASSWORD) u.mustChange = true;
      const token = uid();
      d.sessions[token] = u.id;
      write(d);
      localStorage.setItem(SESSION_KEY, token);
      return publicUser(u);
    },

    async logout() {
      const d = db();
      delete d.sessions[localStorage.getItem(SESSION_KEY)];
      write(d);
      localStorage.removeItem(SESSION_KEY);
    },

    async me() {
      const u = currentUser();
      return u ? publicUser(u) : null;
    },

    async changePassword(oldPassword, newPassword) {
      const d = db();
      const u = requireUser(d);
      if ((await hashPassword(oldPassword, u.salt)) !== u.passwordHash) throw new Error('La password attuale non è corretta.');
      if (String(newPassword).length < MIN_PASSWORD) throw new Error(`La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
      if (newPassword === oldPassword) throw new Error('La nuova password deve essere diversa da quella attuale.');
      u.salt = uid();
      u.passwordHash = await hashPassword(newPassword, u.salt);
      u.mustChange = false;
      write(d);
      return publicUser(u);
    },

    async loadAll(opts = {}) {
      const d = db();
      const me = requireUser(d);
      if (opts.since && opts.since === d.stamp && !opts.full) return { same: true, stamp: d.stamp };
      const users = d.users.map(publicUser).map((u) => (me.isAdmin || u.id === me.id ? u : { id: u.id, name: u.name, roleIds: u.roleIds, active: u.active, avatar: u.avatar }));
      const away = (d.away || []).filter((a) => a.to >= todayISO() && (me.isAdmin || a.userId === me.id));
      return { stamp: d.stamp, full: !!opts.full, users, roles: d.roles, events: d.events, assignments: d.assignments, away };
    },

    // stesso ingresso unico della versione Google: azione + dati
    async call(action, p = {}) {
      switch (action) {
        case 'saveUser': return this.saveUser(p.user, p.password);
        case 'deleteUser': return this.deleteUser(p.id);
        case 'saveAvatar': return this.saveAvatar(p.userId, p.avatar);
        case 'saveProfile': return this.saveProfile(p.email);
        case 'saveRole': return this.saveRole(p.role);
        case 'deleteRole': return this.deleteRole(p.id);
        case 'saveEvent': return this.saveEvent(p.event);
        case 'saveEvents': { const out = []; for (const e of p.events || []) out.push(await this.saveEvent(e)); return out; }
        case 'deleteEvent': return this.deleteEvent(p.id);
        case 'saveAssignment': return this.saveAssignment(p.assignment);
        case 'saveAssignments': { const out = []; for (const a of p.assignments || []) out.push(await this.saveAssignment(a)); return out; }
        case 'deleteAssignment': return this.deleteAssignment(p.id);
        case 'saveAway': return this.saveAway(p.away);
        case 'deleteAway': return this.deleteAway(p.id);
        default: throw new Error('Azione sconosciuta.');
      }
    },

    async saveProfile(email) {
      const d = db();
      const u = requireUser(d);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('L\'indirizzo email non è valido.');
      u.email = String(email || '').trim();
      write(d);
      return publicUser(u);
    },

    async saveAway(a = {}) {
      const d = db();
      const me = requireUser(d);
      if (!DATE_RE.test(a.from || '') || !DATE_RE.test(a.to || '')) throw new Error('Indica le date di inizio e di fine.');
      if (a.to < a.from) throw new Error('La data di fine viene prima di quella di inizio.');
      const row = { id: a.id || uid(), userId: me.isAdmin && a.userId ? a.userId : me.id, from: a.from, to: a.to, note: String(a.note || '').slice(0, 120) };
      (d.away = d.away || []).push(row);
      write(d);
      return row;
    },

    async deleteAway(id) {
      const d = db();
      const me = requireUser(d);
      const row = (d.away || []).find((x) => x.id === id);
      if (row && row.userId !== me.id && !me.isAdmin) throw new Error('Puoi togliere solo le tue date.');
      d.away = (d.away || []).filter((x) => x.id !== id);
      write(d);
    },

    async saveUser(user, password) {
      const d = db();
      const me = requireAdmin(d);
      const username = String(user.username || '').trim().toLowerCase();
      if (!user.name?.trim() || !username) throw new Error('Nome e nome utente sono obbligatori.');
      if (d.users.some((x) => x.username.toLowerCase() === username && x.id !== user.id)) throw new Error('Nome utente già in uso.');
      let u = d.users.find((x) => x.id === user.id);
      if (!u) {
        if (!password) throw new Error('Imposta una password per il nuovo account.');
        u = { id: user.id || uid(), salt: uid() };
        d.users.push(u);
      }
      if (u.id === me.id && (!user.isAdmin || !user.active)) throw new Error('Non puoi togliere l\'accesso amministratore al tuo account.');
      Object.assign(u, { name: user.name.trim(), username, isAdmin: !!user.isAdmin, active: user.active !== false, roleIds: user.roleIds || [], email: String(user.email || '').trim() });
      if (password) {
        if (String(password).length < MIN_PASSWORD) throw new Error(`La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
        u.salt = uid();
        u.passwordHash = await hashPassword(password, u.salt);
        u.mustChange = u.id !== me.id;
      }
      write(d);
      return publicUser(u);
    },

    async saveAvatar(userId, avatar) {
      const d = db();
      const me = requireUser(d);
      const id = userId || me.id;
      if (id !== me.id && !me.isAdmin) throw new Error('Puoi modificare solo il tuo avatar.');
      if (!/^[a-z0-9.]{0,160}$/.test(String(avatar || ''))) throw new Error('Avatar non valido.');
      const u = d.users.find((x) => x.id === id);
      if (!u) throw new Error('Persona non trovata.');
      u.avatar = String(avatar || '');
      write(d);
      return publicUser(u);
    },

    async deleteUser(id) {
      const d = db();
      const me = requireAdmin(d);
      if (id === me.id) throw new Error('Non puoi eliminare il tuo account.');
      d.users = d.users.filter((x) => x.id !== id);
      d.assignments = d.assignments.filter((a) => a.userId !== id);
      d.away = (d.away || []).filter((a) => a.userId !== id);
      write(d);
    },

    async saveRole(role) {
      const d = db();
      requireAdmin(d);
      if (!role.name?.trim()) throw new Error('Il ruolo deve avere un nome.');
      let r = d.roles.find((x) => x.id === role.id);
      if (!r) { r = { id: role.id || uid() }; d.roles.push(r); }
      Object.assign(r, { name: role.name.trim(), color: role.color || '#666666' });
      write(d);
      return r;
    },

    async deleteRole(id) {
      const d = db();
      requireAdmin(d);
      d.roles = d.roles.filter((x) => x.id !== id);
      d.users.forEach((u) => { u.roleIds = (u.roleIds || []).filter((r) => r !== id); });
      d.events.forEach((e) => { delete e.needs[id]; });
      d.assignments = d.assignments.filter((a) => a.roleId !== id);
      write(d);
    },

    async saveEvent(event) {
      const d = db();
      requireAdmin(d);
      if (!event.title?.trim() || !DATE_RE.test(event.date || '')) throw new Error('Titolo e data sono obbligatori.');
      let e = d.events.find((x) => x.id === event.id);
      if (!e) { e = { id: event.id || uid() }; d.events.push(e); }
      Object.assign(e, { title: event.title.trim(), date: event.date, time: event.time || '', notes: event.notes || '', needs: event.needs || {} });
      write(d);
      return e;
    },

    async deleteEvent(id) {
      const d = db();
      requireAdmin(d);
      d.events = d.events.filter((x) => x.id !== id);
      d.assignments = d.assignments.filter((a) => a.eventId !== id);
      write(d);
    },

    async saveAssignment(a) {
      const d = db();
      const me = requireUser(d);
      const existing = d.assignments.find((x) => x.id === a.id);
      const next = { ...existing, ...a, id: existing ? existing.id : a.id || uid(), presence: a.presence ?? existing?.presence ?? '' };
      const event = d.events.find((e) => e.id === next.eventId);
      checkAssignment({ me, next, existing, event, assignments: d.assignments, today: todayISO() });
      if (existing) Object.assign(existing, next); else d.assignments.push(next);
      write(d);
      return next;
    },

    async deleteAssignment(id) {
      const d = db();
      const me = requireUser(d);
      const existing = d.assignments.find((x) => x.id === id);
      const event = existing && d.events.find((e) => e.id === existing.eventId);
      checkAssignmentDelete({ me, existing, event, today: todayISO() });
      d.assignments = d.assignments.filter((x) => x.id !== id);
      write(d);
    },
  };
}
