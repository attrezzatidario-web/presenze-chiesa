// Livello dati "di prova": tutto in localStorage nel browser.
// Ha la stessa interfaccia di sheets.js, così si può cambiare backend da config.js.
import { uid, hashPassword, todayISO, addDays, nextWeekday } from '../util.js';
import { checkAssignment, checkAssignmentDelete, STATUS, PRESENCE } from './rules.js';

const DB_KEY = 'presenze.db.v1';
const SESSION_KEY = 'presenze.local.session';

const read = () => JSON.parse(localStorage.getItem(DB_KEY) || 'null');
const write = (db) => localStorage.setItem(DB_KEY, JSON.stringify(db));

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
  const db = { users, roles, events, assignments, sessions: {} };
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
      const u = d.users.find((x) => x.username.toLowerCase() === String(username).trim().toLowerCase());
      if (!u || !u.active || (await hashPassword(password, u.salt)) !== u.passwordHash) {
        throw new Error('Nome utente o password non corretti.');
      }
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
      if (String(newPassword).length < 4) throw new Error('La nuova password deve avere almeno 4 caratteri.');
      u.salt = uid();
      u.passwordHash = await hashPassword(newPassword, u.salt);
      write(d);
    },

    async loadAll() {
      const d = db();
      const me = requireUser(d);
      const users = d.users.map(publicUser).map((u) => (me.isAdmin ? u : { id: u.id, name: u.name, roleIds: u.roleIds, active: u.active, avatar: u.avatar }));
      return { users, roles: d.roles, events: d.events, assignments: d.assignments };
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
        u = { id: uid(), salt: uid() };
        d.users.push(u);
      }
      if (u.id === me.id && (!user.isAdmin || !user.active)) throw new Error('Non puoi togliere l\'accesso amministratore al tuo account.');
      Object.assign(u, { name: user.name.trim(), username, isAdmin: !!user.isAdmin, active: user.active !== false, roleIds: user.roleIds || [] });
      if (password) {
        u.salt = uid();
        u.passwordHash = await hashPassword(password, u.salt);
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
      write(d);
    },

    async saveRole(role) {
      const d = db();
      requireAdmin(d);
      if (!role.name?.trim()) throw new Error('Il ruolo deve avere un nome.');
      let r = d.roles.find((x) => x.id === role.id);
      if (!r) { r = { id: uid() }; d.roles.push(r); }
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
      if (!event.title?.trim() || !event.date) throw new Error('Titolo e data sono obbligatori.');
      let e = d.events.find((x) => x.id === event.id);
      if (!e) { e = { id: uid() }; d.events.push(e); }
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
      const next = { ...existing, ...a, id: existing ? existing.id : uid(), presence: a.presence ?? existing?.presence ?? '' };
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
