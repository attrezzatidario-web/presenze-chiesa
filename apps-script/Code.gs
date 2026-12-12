/**
 * Presenze Chiesa: backend su Google Sheets.
 *
 * Come si installa (vedi anche il README):
 * 1. Crea un foglio Google vuoto, poi Estensioni > Apps Script.
 * 2. Incolla questo file al posto del contenuto di Codice.gs e salva.
 * 3. Esegui una volta la funzione `setup`: crea le schede, l'account admin / admin
 *    e attiva i promemoria per email (Google chiede il permesso di inviare email).
 * 4. Esegui il deployment > Nuovo deployment > Applicazione web:
 *    "Esegui come: Me", "Chi ha accesso: Chiunque". Copia l'URL che finisce con /exec.
 * 5. Nell'app, in js/config.js: backend: 'sheets', sheetsUrl: '<URL>'.
 * 6. Accedi con admin / admin: l'app ti chiede subito una password nuova.
 *
 * Aggiornare lo script: incolla la versione nuova, salva, esegui `setup` una volta,
 * poi "Gestisci deployment > Modifica (matita) > Versione: Nuova versione > Esegui il deployment".
 */

const APP_URL = 'https://attrezzatidario-web.github.io/presenze-chiesa/';
const SCHEMA = '3';
const TABLES = {
  Utenti: ['id', 'name', 'username', 'salt', 'passwordHash', 'isAdmin', 'roleIds', 'active', 'avatar', 'email', 'mustChange'],
  Ruoli: ['id', 'name', 'color'],
  Eventi: ['id', 'title', 'date', 'time', 'notes', 'needs'],
  Turni: ['id', 'eventId', 'roleId', 'userId', 'status', 'presence'],
  Sessioni: ['token', 'userId', 'expires'],
  Assenze: ['id', 'userId', 'from', 'to', 'note'],
};
const SESSION_DAYS = 365;
const MIN_PASSWORD = 8;
const MAX_TRIES = 5;          // tentativi di accesso sbagliati prima del blocco
const BLOCK_MINUTES = 15;
const HISTORY_MONTHS = 12;    // storico scaricato di base
const STATUS = { ASSEGNATO: 'assegnato', CONFERMATO: 'confermato', RIFIUTATO: 'rifiutato' };

/* ---------- Installazione e aggiornamento ---------- */

function setup() {
  const ss = SpreadsheetApp.getActive();
  ensureSchema(true);
  if (!readTable('Utenti').rows.length) {
    const ruoli = [
      { id: uid(), name: 'Mixer audio', color: '#3b6fd8' },
      { id: uid(), name: 'Video / regia', color: '#d0443e' },
    ];
    ruoli.forEach(function (r) { upsert('Ruoli', 'id', r); });
    const salt = uid();
    upsert('Utenti', 'id', {
      id: uid(), name: 'Amministratore', username: 'admin', salt: salt, passwordHash: hash('admin', salt),
      isAdmin: true, roleIds: ruoli.map(function (r) { return r.id; }), active: true, mustChange: true,
    });
  }
  const s1 = ss.getSheetByName('Foglio1') || ss.getSheetByName('Sheet1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  attivaPromemoria();
}

// crea le schede mancanti e aggiorna le intestazioni (anche se si dimentica di eseguire setup)
function ensureSchema(force) {
  const props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty('schema') === SCHEMA) return;
  const ss = SpreadsheetApp.getActive();
  Object.keys(TABLES).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const n = TABLES[name].length;
    if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
    sh.getRange(1, 1, sh.getMaxRows(), n).setNumberFormat('@');
    sh.getRange(1, 1, 1, n).setValues([TABLES[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  props.setProperty('schema', SCHEMA);
  touch();
}

// promemoria: ogni giorno alle 18 un'email a chi è in turno il giorno dopo
function attivaPromemoria() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'promemoria') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('promemoria').timeBased().everyDays(1).atHour(18).create();
}

function promemoria() {
  const tomorrow = Utilities.formatDate(new Date(Date.now() + 864e5), tz(), 'yyyy-MM-dd');
  const events = readTable('Eventi').rows.filter(function (e) { return e.date === tomorrow; });
  if (!events.length) return;
  const users = byId(readTable('Utenti').rows), roles = byId(readTable('Ruoli').rows);
  const turni = readTable('Turni').rows;
  events.forEach(function (ev) {
    turni.filter(function (a) { return a.eventId === ev.id && a.status !== STATUS.RIFIUTATO; }).forEach(function (a) {
      const u = users[a.userId];
      if (!u || !u.active || !validEmail(u.email)) return;
      const role = roles[a.roleId] ? roles[a.roleId].name : '';
      const confirm = a.status === STATUS.ASSEGNATO ? '\n\nNon hai ancora confermato: apri l\'app e tocca «Confermo» oppure «Non posso».' : '';
      sendMail(u.email, 'Promemoria: domani sei in turno (' + role + ')',
        'Ciao ' + firstName(u.name) + ',\n\ndomani sei in turno:\n\n' + ev.title + '\n' + niceDate(ev.date) + (ev.time ? ' alle ' + ev.time : '') +
        '\nRuolo: ' + role + (ev.notes ? '\nNote: ' + ev.notes : '') + confirm + '\n\nApri l\'app: ' + APP_URL + '\n\nGrazie per il tuo servizio!');
    });
  });
}

/* ---------- Ingresso HTTP ---------- */

const READ_ONLY = { me: true, loadAll: true };

function doPost(e) {
  let out;
  let lock = null;
  memo = {};
  try {
    const req = JSON.parse(e.postData.contents);
    currentAction = String(req.action || '');
    const handler = ACTIONS[req.action];
    if (!handler) throw new AppError('Azione sconosciuta.');
    // le letture non aspettano in fila; le modifiche sì, una alla volta
    if (!READ_ONLY[req.action] || PropertiesService.getScriptProperties().getProperty('schema') !== SCHEMA) {
      lock = LockService.getScriptLock();
      if (!lock.tryLock(25000)) { lock = null; throw new AppError('Il foglio è occupato da altre modifiche: riprova tra qualche secondo.'); }
      ensureSchema(false);
    }
    out = { ok: true, result: handler(req.payload || {}, req.token) };
  } catch (err) {
    out = { ok: false, error: err instanceof AppError ? err.message : 'Errore del server: ' + err.message, code: err.code || '' };
  } finally {
    if (lock) lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('Presenze Chiesa: il backend è attivo.');
}

function AppError(message, code) { this.message = message; this.code = code || ''; }
AppError.prototype = Object.create(Error.prototype);

/* ---------- Azioni ---------- */

const ACTIONS = {
  login: function (p) {
    const username = String(p.username || '').trim().toLowerCase();
    const cache = CacheService.getScriptCache();
    const key = 'fail:' + username;
    const fails = Number(cache.get(key) || 0);
    if (fails >= MAX_TRIES) throw new AppError('Troppi tentativi sbagliati: riprova tra ' + BLOCK_MINUTES + ' minuti.');
    const u = readTable('Utenti').rows.filter(function (x) { return x.username === username; })[0];
    if (!u || !u.active || hash(p.password || '', u.salt) !== u.passwordHash) {
      cache.put(key, String(fails + 1), BLOCK_MINUTES * 60);
      const left = MAX_TRIES - fails - 1;
      throw new AppError('Nome utente o password non corretti.' + (left > 0 && left <= 2 ? ' Ancora ' + left + (left === 1 ? ' tentativo.' : ' tentativi.') : ''));
    }
    cache.remove(key);
    // password troppo corta o ancora quella iniziale: va cambiata al primo accesso
    if (String(p.password || '').length < MIN_PASSWORD && !u.mustChange) { u.mustChange = true; upsert('Utenti', 'id', u); }
    const token = Utilities.getUuid() + Utilities.getUuid();
    cleanSessions();
    upsert('Sessioni', 'token', { token: token, userId: u.id, expires: String(Date.now() + SESSION_DAYS * 864e5) });
    return { token: token, user: publicUser(u) };
  },
  logout: function (p, token) { deleteWhere('Sessioni', function (s) { return s.token === token; }); return true; },
  me: function (p, token) { return publicUser(requireUser(token)); },

  changePassword: function (p, token) {
    const u = requireUser(token);
    if (hash(p.oldPassword || '', u.salt) !== u.passwordHash) throw new AppError('La password attuale non è corretta.');
    checkPassword(p.newPassword);
    if (p.newPassword === p.oldPassword) throw new AppError('La nuova password deve essere diversa da quella attuale.');
    u.salt = uid();
    u.passwordHash = hash(p.newPassword, u.salt);
    u.mustChange = false;
    upsert('Utenti', 'id', u);
    touch();
    return publicUser(u);
  },

  // dati per l'app; se non è cambiato nulla dall'ultima volta risponde solo «uguale»
  loadAll: function (p, token) {
    const me = requireUser(token);
    const stamp = getStamp();
    if (p.since && p.since === stamp && !p.full) return { same: true, stamp: stamp };
    const from = p.full ? '' : Utilities.formatDate(new Date(Date.now() - HISTORY_MONTHS * 30.5 * 864e5), tz(), 'yyyy-MM-dd');
    const events = readTable('Eventi').rows.filter(function (e) { return e.date >= from; });
    const ids = {};
    events.forEach(function (e) { ids[e.id] = true; });
    const users = readTable('Utenti').rows.map(function (u) {
      const pu = publicUser(u);
      return me.isAdmin || u.id === me.id ? pu : { id: pu.id, name: pu.name, roleIds: pu.roleIds, active: pu.active, avatar: pu.avatar };
    });
    const away = readTable('Assenze').rows.filter(function (a) { return a.to >= todayIso() && (me.isAdmin || a.userId === me.id); });
    return {
      stamp: stamp,
      full: !!p.full,
      users: users,
      roles: readTable('Ruoli').rows,
      events: events,
      assignments: readTable('Turni').rows.filter(function (a) { return ids[a.eventId]; }),
      away: away,
    };
  },

  saveUser: function (p, token) {
    const me = requireAdmin(token);
    const user = p.user || {};
    const username = String(user.username || '').trim().toLowerCase();
    if (!String(user.name || '').trim() || !username) throw new AppError('Nome e nome utente sono obbligatori.');
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw new AppError('Il nome utente può avere solo lettere, numeri, punto e trattino.');
    const all = readTable('Utenti').rows;
    if (all.some(function (x) { return x.username === username && x.id !== user.id; })) throw new AppError('Nome utente già in uso.');
    let u = all.filter(function (x) { return x.id === user.id; })[0];
    if (!u) {
      if (!p.password) throw new AppError('Imposta una password per il nuovo account.');
      u = { id: cleanId(user.id), salt: uid() };
    }
    if (u.id === me.id && (!user.isAdmin || user.active === false)) throw new AppError('Non puoi togliere l\'accesso amministratore al tuo account.');
    const email = String(user.email || '').trim();
    if (email && !validEmail(email)) throw new AppError('L\'indirizzo email non è valido.');
    u.name = String(user.name).trim();
    u.username = username;
    u.isAdmin = !!user.isAdmin;
    u.active = user.active !== false;
    u.roleIds = user.roleIds || [];
    u.email = email;
    if (p.password) {
      checkPassword(p.password);
      u.salt = uid();
      u.passwordHash = hash(p.password, u.salt);
      u.mustChange = u.id !== me.id; // password data dall'amministratore: la persona la cambia al primo accesso
    }
    upsert('Utenti', 'id', u);
    if (!u.active) deleteWhere('Sessioni', function (s) { return s.userId === u.id; });
    touch();
    return publicUser(u);
  },

  // la persona modifica la propria email
  saveProfile: function (p, token) {
    const u = requireUser(token);
    const email = String(p.email || '').trim();
    if (email && !validEmail(email)) throw new AppError('L\'indirizzo email non è valido.');
    u.email = email;
    upsert('Utenti', 'id', u);
    touch();
    return publicUser(u);
  },

  // avatar: ognuno modifica il proprio, l'amministratore quello di tutti
  saveAvatar: function (p, token) {
    const me = requireUser(token);
    const id = p.userId || me.id;
    if (id !== me.id && !me.isAdmin) throw new AppError('Puoi modificare solo il tuo avatar.');
    const avatar = String(p.avatar || '');
    if (!/^[a-z0-9.]{0,160}$/.test(avatar)) throw new AppError('Avatar non valido.');
    const u = readTable('Utenti').rows.filter(function (x) { return x.id === id; })[0];
    if (!u) throw new AppError('Persona non trovata.');
    u.avatar = avatar;
    upsert('Utenti', 'id', u);
    touch();
    return publicUser(u);
  },

  deleteUser: function (p, token) {
    const me = requireAdmin(token);
    if (p.id === me.id) throw new AppError('Non puoi eliminare il tuo account.');
    deleteWhere('Utenti', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.userId === p.id; });
    deleteWhere('Sessioni', function (x) { return x.userId === p.id; });
    deleteWhere('Assenze', function (x) { return x.userId === p.id; });
    touch();
    return true;
  },

  saveRole: function (p, token) {
    requireAdmin(token);
    const r = p.role || {};
    if (!String(r.name || '').trim()) throw new AppError('Il ruolo deve avere un nome.');
    const color = /^#[0-9a-fA-F]{6}$/.test(String(r.color || '')) ? r.color : '#666666';
    const row = { id: cleanId(r.id), name: String(r.name).trim(), color: color };
    upsert('Ruoli', 'id', row);
    touch();
    return row;
  },

  deleteRole: function (p, token) {
    requireAdmin(token);
    deleteWhere('Ruoli', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.roleId === p.id; });
    rewriteWhere('Utenti', function (u) {
      if (u.roleIds.indexOf(p.id) < 0) return false;
      u.roleIds = u.roleIds.filter(function (r) { return r !== p.id; });
      return true;
    });
    rewriteWhere('Eventi', function (ev) {
      if (ev.needs[p.id] === undefined) return false;
      delete ev.needs[p.id];
      return true;
    });
    touch();
    return true;
  },

  saveEvent: function (p, token) {
    requireAdmin(token);
    const row = eventRow(p.event || {});
    upsert('Eventi', 'id', row);
    touch();
    return row;
  },

  // più eventi insieme (eventi ripetuti)
  saveEvents: function (p, token) {
    requireAdmin(token);
    const have = byId(readTable('Eventi').rows);
    const rows = (p.events || []).slice(0, 120).map(eventRow);
    appendRows('Eventi', rows.filter(function (r) { if (have[r.id]) return false; have[r.id] = r; return true; })); // già salvati (nuovo tentativo): non si duplicano
    touch();
    return rows;
  },

  deleteEvent: function (p, token) {
    requireAdmin(token);
    deleteWhere('Eventi', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.eventId === p.id; });
    touch();
    return true;
  },

  saveAssignment: function (p, token) {
    const me = requireUser(token);
    const row = assignmentRow(me, p.assignment || {});
    upsert('Turni', 'id', row.row);
    touch();
    if (row.declined) notifyReplacement(me, row.row);
    return row.row;
  },

  // più turni insieme (proposta automatica dell'amministratore)
  saveAssignments: function (p, token) {
    const me = requireAdmin(token);
    const out = [];
    const have = byId(readTable('Turni').rows);
    (p.assignments || []).slice(0, 200).forEach(function (a) {
      if (a.id && have[a.id]) { out.push(have[a.id]); return; } // già salvato a un tentativo precedente
      const r = assignmentRow(me, a).row;
      out.push(r);
      memo.Turni.rows.push(decode('Turni', Object.assign({}, r))); // così il controllo dei posti vale anche per i successivi
    });
    appendRows('Turni', out.filter(function (r) { return !have[r.id]; }));
    touch();
    return out;
  },

  deleteAssignment: function (p, token) {
    const me = requireUser(token);
    const existing = readTable('Turni').rows.filter(function (x) { return x.id === p.id; })[0];
    const event = existing && readTable('Eventi').rows.filter(function (e) { return e.id === existing.eventId; })[0];
    if (!me.isAdmin) {
      if (!existing || existing.userId !== me.id) throw new AppError('Puoi gestire solo i tuoi turni.');
      if (event && event.date < todayIso()) throw new AppError('Non puoi modificare turni passati.');
    }
    deleteWhere('Turni', function (x) { return x.id === p.id; });
    touch();
    return true;
  },

  // periodi in cui una persona non c'è
  saveAway: function (p, token) {
    const me = requireUser(token);
    const a = p.away || {};
    const userId = me.isAdmin && a.userId ? a.userId : me.id;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.from || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.to || ''))) throw new AppError('Indica le date di inizio e di fine.');
    if (a.to < a.from) throw new AppError('La data di fine viene prima di quella di inizio.');
    const row = { id: cleanId(a.id), userId: userId, from: a.from, to: a.to, note: String(a.note || '').slice(0, 120) };
    upsert('Assenze', 'id', row);
    touch();
    return row;
  },

  deleteAway: function (p, token) {
    const me = requireUser(token);
    const row = readTable('Assenze').rows.filter(function (x) { return x.id === p.id; })[0];
    if (row && row.userId !== me.id && !me.isAdmin) throw new AppError('Puoi togliere solo le tue date.');
    deleteWhere('Assenze', function (x) { return x.id === p.id; });
    touch();
    return true;
  },
};

function eventRow(ev) {
  if (!String(ev.title || '').trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ''))) throw new AppError('Titolo e data sono obbligatori.');
  const needs = {};
  Object.keys(ev.needs || {}).forEach(function (k) { const n = Math.floor(Number(ev.needs[k])); if (n > 0) needs[k] = Math.min(n, 50); });
  return { id: cleanId(ev.id), title: String(ev.title).trim().slice(0, 80), date: ev.date, time: /^\d{2}:\d{2}$/.test(String(ev.time || '')) ? ev.time : '', notes: String(ev.notes || '').slice(0, 200), needs: needs };
}

function assignmentRow(me, a) {
  const all = readTable('Turni').rows;
  const existing = a.id ? all.filter(function (x) { return x.id === a.id; })[0] : null;
  const next = Object.assign({}, existing || {}, a);
  next.id = existing ? existing.id : cleanId(a.id);
  next.presence = a.presence !== undefined ? a.presence : (existing ? existing.presence : '');
  const event = readTable('Eventi').rows.filter(function (e) { return e.id === next.eventId; })[0];
  checkAssignment(me, next, existing, event, all, todayIso());
  return {
    row: { id: next.id, eventId: next.eventId, roleId: next.roleId, userId: next.userId, status: next.status, presence: next.presence || '' },
    declined: !me.isAdmin && existing && existing.status !== STATUS.RIFIUTATO && next.status === STATUS.RIFIUTATO,
  };
}

// chi non può esserci: avvisa per email chi ha lo stesso ruolo ed è libero
function notifyReplacement(me, a) {
  try {
    const ev = readTable('Eventi').rows.filter(function (e) { return e.id === a.eventId; })[0];
    const role = readTable('Ruoli').rows.filter(function (r) { return r.id === a.roleId; })[0];
    if (!ev || !role) return;
    const busy = {};
    readTable('Turni').rows.forEach(function (t) { if (t.eventId === ev.id && t.status !== STATUS.RIFIUTATO) busy[t.userId] = true; });
    const away = {};
    readTable('Assenze').rows.forEach(function (x) { if (x.from <= ev.date && x.to >= ev.date) away[x.userId] = true; });
    readTable('Utenti').rows.forEach(function (u) {
      if (u.id === me.id || !u.active || busy[u.id] || away[u.id] || u.roleIds.indexOf(role.id) < 0 || !validEmail(u.email)) return;
      sendMail(u.email, 'Cercasi sostituto: ' + role.name + ', ' + niceDate(ev.date),
        'Ciao ' + firstName(u.name) + ',\n\n' + me.name + ' non può esserci e serve qualcuno al suo posto:\n\n' + ev.title + '\n' + niceDate(ev.date) +
        (ev.time ? ' alle ' + ev.time : '') + '\nRuolo: ' + role.name + '\n\nSe puoi, apri l\'app e tocca «Mi offro»: ' + APP_URL + '\n\nGrazie!');
    });
  } catch (err) { /* le email non devono bloccare il salvataggio */ }
}

/* Stesse regole di js/data/rules.js */
function checkAssignment(me, next, existing, event, assignments, today) {
  if (!event) throw new AppError('Evento non trovato.');
  if ([STATUS.ASSEGNATO, STATUS.CONFERMATO, STATUS.RIFIUTATO].indexOf(next.status) < 0) throw new AppError('Stato non valido.');
  if (['', 'presente', 'assente'].indexOf(next.presence || '') < 0) throw new AppError('Presenza non valida.');
  const need = Number((event.needs || {})[next.roleId] || 0);
  if (!need) throw new AppError('Questo ruolo non è previsto per l\'evento.');
  const others = assignments.filter(function (a) { return a.eventId === next.eventId && a.roleId === next.roleId && a.id !== next.id; });
  if (others.some(function (a) { return a.userId === next.userId; })) throw new AppError('Questa persona è già in turno per questo ruolo.');
  const active = others.filter(function (a) { return a.status !== STATUS.RIFIUTATO; });
  const wasFree = !existing || existing.status === STATUS.RIFIUTATO;
  if (wasFree && next.status !== STATUS.RIFIUTATO && active.length >= need) throw new AppError('I posti per questo ruolo sono già coperti.');
  if (me.isAdmin) return;
  if (event.date < today) throw new AppError('Non puoi modificare turni passati.');
  if (next.userId !== me.id) throw new AppError('Puoi gestire solo i tuoi turni.');
  if (me.roleIds.indexOf(next.roleId) < 0) throw new AppError('Non hai questo ruolo.');
  if (existing) {
    if (existing.userId !== me.id) throw new AppError('Puoi gestire solo i tuoi turni.');
    if ((next.presence || '') !== (existing.presence || '')) throw new AppError('Solo l\'amministratore segna le presenze.');
    if ([STATUS.CONFERMATO, STATUS.RIFIUTATO].indexOf(next.status) < 0) throw new AppError('Stato non valido.');
  } else if (next.status !== STATUS.CONFERMATO || next.presence) {
    throw new AppError('Stato non valido.');
  }
}

/* ---------- Sessioni e utenti ---------- */

function requireUser(token) {
  const s = token && readTable('Sessioni').rows.filter(function (x) { return x.token === token; })[0];
  if (!s || Number(s.expires) < Date.now()) throw new AppError('Sessione scaduta, accedi di nuovo.', 'AUTH');
  const u = readTable('Utenti').rows.filter(function (x) { return x.id === s.userId; })[0];
  if (!u || !u.active) throw new AppError('Account non attivo.', 'AUTH');
  // password da cambiare: finché non la cambia può solo cambiarla (o uscire)
  if (u.mustChange && ['changePassword', 'me', 'logout'].indexOf(currentAction) < 0) throw new AppError('Prima scegli una password nuova.', 'MUST');
  return u;
}

function requireAdmin(token) {
  const u = requireUser(token);
  if (!u.isAdmin) throw new AppError('Serve un account amministratore.');
  return u;
}

function cleanSessions() {
  const now = Date.now();
  deleteWhere('Sessioni', function (s) { return Number(s.expires) < now; });
}

function checkPassword(pw) {
  if (String(pw || '').length < MIN_PASSWORD) throw new AppError('La password deve avere almeno ' + MIN_PASSWORD + ' caratteri.');
}

function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username, isAdmin: u.isAdmin, roleIds: u.roleIds, active: u.active, avatar: u.avatar || '', email: u.email || '', mustChange: !!u.mustChange };
}

/* ---------- Accesso alle schede ----------
   Ogni scheda si legge una sola volta per richiesta (memo); scrivere la fa rileggere. */

let memo = {};
let currentAction = '';

function sheet(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new AppError('Manca la scheda "' + name + '": esegui setup().');
  return sh;
}

function decode(name, obj) {
  if (name === 'Utenti') {
    obj.isAdmin = obj.isAdmin === '1' || obj.isAdmin === true;
    obj.active = obj.active === '1' || obj.active === true;
    obj.mustChange = obj.mustChange === '1' || obj.mustChange === true;
    obj.roleIds = Array.isArray(obj.roleIds) ? obj.roleIds : obj.roleIds ? obj.roleIds.split(',') : [];
  }
  if (name === 'Eventi' && typeof obj.needs === 'string') {
    try { obj.needs = obj.needs ? JSON.parse(obj.needs) : {}; } catch (e) { obj.needs = {}; }
  }
  return obj;
}

function encode(name, obj) {
  return TABLES[name].map(function (h) {
    const v = obj[h];
    if (name === 'Utenti' && (h === 'isAdmin' || h === 'active' || h === 'mustChange')) return v ? '1' : '0';
    if (name === 'Utenti' && h === 'roleIds') return (v || []).join(',');
    if (name === 'Eventi' && h === 'needs') return JSON.stringify(v || {});
    return v === undefined || v === null ? '' : String(v);
  });
}

function readTable(name) {
  if (memo[name]) return memo[name];
  const sh = sheet(name);
  const headers = TABLES[name];
  const last = sh.getLastRow();
  const values = last > 1 ? sh.getRange(2, 1, last - 1, headers.length).getDisplayValues() : [];
  const rows = [];
  values.forEach(function (row, i) {
    if (!row[0]) return;
    const obj = {};
    headers.forEach(function (h, j) { obj[h] = row[j]; });
    Object.defineProperty(obj, '_row', { value: i + 2, enumerable: false });
    rows.push(decode(name, obj));
  });
  memo[name] = { sheet: sh, rows: rows };
  return memo[name];
}

function upsert(name, key, obj) {
  const t = readTable(name);
  const found = t.rows.filter(function (r) { return r[key] === obj[key]; })[0];
  const values = [encode(name, obj)];
  if (found) t.sheet.getRange(found._row, 1, 1, values[0].length).setNumberFormat('@').setValues(values);
  else t.sheet.getRange(t.sheet.getLastRow() + 1, 1, 1, values[0].length).setNumberFormat('@').setValues(values);
  delete memo[name];
}

function appendRows(name, objs) {
  if (!objs.length) return;
  const sh = sheet(name);
  const values = objs.map(function (o) { return encode(name, o); });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, values[0].length).setNumberFormat('@').setValues(values);
  delete memo[name];
}

// modifica in memoria le righe per cui change() restituisce true e le riscrive
function rewriteWhere(name, change) {
  const t = readTable(name);
  t.rows.forEach(function (r) {
    if (change(r)) t.sheet.getRange(r._row, 1, 1, TABLES[name].length).setNumberFormat('@').setValues([encode(name, r)]);
  });
  delete memo[name];
}

function deleteWhere(name, pred) {
  const t = readTable(name);
  const rows = t.rows.filter(pred).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  // righe vicine cancellate in un colpo solo
  let i = 0;
  while (i < rows.length) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1] === rows[j] - 1) j++;
    t.sheet.deleteRows(rows[j], j - i + 1);
    i = j + 1;
  }
  delete memo[name];
}

/* ---------- Varie ---------- */

function uid() { return Utilities.getUuid(); }
// l'app crea gli id da sé: così un nuovo tentativo dopo un errore di rete non crea doppioni
function cleanId(id) { return /^[A-Za-z0-9-]{8,64}$/.test(String(id || '')) ? String(id) : uid(); }
function tz() { return Session.getScriptTimeZone() || 'Europe/Rome'; }
function todayIso() { return Utilities.formatDate(new Date(), tz(), 'yyyy-MM-dd'); }
function getStamp() { return PropertiesService.getScriptProperties().getProperty('stamp') || '0'; }
function touch() { PropertiesService.getScriptProperties().setProperty('stamp', String(Date.now())); }
function byId(rows) { const m = {}; rows.forEach(function (r) { m[r.id] = r; }); return m; }
function firstName(n) { return String(n || '').split(' ')[0]; }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '')); }

function niceDate(iso) {
  const days = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const p = iso.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  const s = days[d.getDay()] + ' ' + p[2] + ' ' + months[p[1] - 1];
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function sendMail(to, subject, body) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return;
    MailApp.sendEmail({ to: to, subject: subject, body: body, name: 'Presenze Chiesa' });
  } catch (err) { /* quota finita o indirizzo errato: si va avanti */ }
}

function hash(password, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + password, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16); })
    .map(function (h) { return h.length === 1 ? '0' + h : h; }).join('');
}
