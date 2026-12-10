/**
 * Presenze Chiesa: backend su Google Sheets.
 *
 * Come si installa (vedi anche il README):
 * 1. Crea un foglio Google vuoto, poi Estensioni > Apps Script.
 * 2. Incolla questo file al posto del contenuto di Codice.gs e salva.
 * 3. Esegui una volta la funzione `setup` (crea le schede e l'account admin / admin).
 * 4. Esegui il deployment > Nuovo deployment > Applicazione web:
 *    "Esegui come: Me", "Chi ha accesso: Chiunque". Copia l'URL che finisce con /exec.
 * 5. Nell'app, in js/config.js: backend: 'sheets', sheetsUrl: '<URL>'.
 * 6. Accedi con admin / admin e cambia subito la password dal Profilo.
 */

const TABLES = {
  Utenti: ['id', 'name', 'username', 'salt', 'passwordHash', 'isAdmin', 'roleIds', 'active', 'avatar'],
  Ruoli: ['id', 'name', 'color'],
  Eventi: ['id', 'title', 'date', 'time', 'notes', 'needs'],
  Turni: ['id', 'eventId', 'roleId', 'userId', 'status', 'presence'],
  Sessioni: ['token', 'userId', 'expires'],
};
const SESSION_DAYS = 60;
const STATUS = { ASSEGNATO: 'assegnato', CONFERMATO: 'confermato', RIFIUTATO: 'rifiutato' };

/* ---------- Installazione ---------- */

function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(TABLES).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    sh.getRange(1, 1, sh.getMaxRows(), TABLES[name].length).setNumberFormat('@');
    sh.getRange(1, 1, 1, TABLES[name].length).setValues([TABLES[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  if (!readTable('Utenti').rows.length) {
    const ruoli = [
      { id: uid(), name: 'Mixer audio', color: '#3b6fd8' },
      { id: uid(), name: 'Video / regia', color: '#d0443e' },
    ];
    ruoli.forEach(function (r) { upsert('Ruoli', 'id', r); });
    const salt = uid();
    upsert('Utenti', 'id', {
      id: uid(), name: 'Amministratore', username: 'admin', salt: salt, passwordHash: hash('admin', salt),
      isAdmin: true, roleIds: ruoli.map(function (r) { return r.id; }), active: true,
    });
  }
  const s1 = ss.getSheetByName('Foglio1') || ss.getSheetByName('Sheet1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
}

/* ---------- Ingresso HTTP ---------- */

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const handler = ACTIONS[req.action];
    if (!handler) throw new AppError('Azione sconosciuta.');
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      out = { ok: true, result: handler(req.payload || {}, req.token) };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    out = { ok: false, error: err instanceof AppError ? err.message : 'Errore del server: ' + err.message, code: err.code || '' };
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
    const u = readTable('Utenti').rows.filter(function (x) { return x.username === username; })[0];
    if (!u || !u.active || hash(p.password || '', u.salt) !== u.passwordHash) throw new AppError('Nome utente o password non corretti.');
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
    if (String(p.newPassword || '').length < 4) throw new AppError('La nuova password deve avere almeno 4 caratteri.');
    u.salt = uid();
    u.passwordHash = hash(p.newPassword, u.salt);
    upsert('Utenti', 'id', u);
    return true;
  },

  loadAll: function (p, token) {
    const me = requireUser(token);
    const users = readTable('Utenti').rows.map(function (u) {
      const pu = publicUser(u);
      return me.isAdmin ? pu : { id: pu.id, name: pu.name, roleIds: pu.roleIds, active: pu.active, avatar: pu.avatar };
    });
    return {
      users: users,
      roles: readTable('Ruoli').rows,
      events: readTable('Eventi').rows,
      assignments: readTable('Turni').rows,
    };
  },

  saveUser: function (p, token) {
    const me = requireAdmin(token);
    const user = p.user || {};
    const username = String(user.username || '').trim().toLowerCase();
    if (!String(user.name || '').trim() || !username) throw new AppError('Nome e nome utente sono obbligatori.');
    const all = readTable('Utenti').rows;
    if (all.some(function (x) { return x.username === username && x.id !== user.id; })) throw new AppError('Nome utente già in uso.');
    let u = all.filter(function (x) { return x.id === user.id; })[0];
    if (!u) {
      if (!p.password) throw new AppError('Imposta una password per il nuovo account.');
      u = { id: uid(), salt: uid() };
    }
    if (u.id === me.id && (!user.isAdmin || user.active === false)) throw new AppError('Non puoi togliere l\'accesso amministratore al tuo account.');
    u.name = String(user.name).trim();
    u.username = username;
    u.isAdmin = !!user.isAdmin;
    u.active = user.active !== false;
    u.roleIds = user.roleIds || [];
    if (p.password) { u.salt = uid(); u.passwordHash = hash(p.password, u.salt); }
    upsert('Utenti', 'id', u);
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
    const sh = sheet('Utenti');
    if (sh.getRange(1, TABLES.Utenti.length).getValue() !== 'avatar') sh.getRange(1, 1, 1, TABLES.Utenti.length).setValues([TABLES.Utenti]).setFontWeight('bold');
    u.avatar = avatar;
    upsert('Utenti', 'id', u);
    return publicUser(u);
  },

  deleteUser: function (p, token) {
    const me = requireAdmin(token);
    if (p.id === me.id) throw new AppError('Non puoi eliminare il tuo account.');
    deleteWhere('Utenti', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.userId === p.id; });
    deleteWhere('Sessioni', function (x) { return x.userId === p.id; });
    return true;
  },

  saveRole: function (p, token) {
    requireAdmin(token);
    const r = p.role || {};
    if (!String(r.name || '').trim()) throw new AppError('Il ruolo deve avere un nome.');
    const row = { id: r.id || uid(), name: String(r.name).trim(), color: r.color || '#666666' };
    upsert('Ruoli', 'id', row);
    return row;
  },

  deleteRole: function (p, token) {
    requireAdmin(token);
    deleteWhere('Ruoli', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.roleId === p.id; });
    readTable('Utenti').rows.forEach(function (u) {
      if (u.roleIds.indexOf(p.id) >= 0) { u.roleIds = u.roleIds.filter(function (r) { return r !== p.id; }); upsert('Utenti', 'id', u); }
    });
    readTable('Eventi').rows.forEach(function (ev) {
      if (ev.needs[p.id] !== undefined) { delete ev.needs[p.id]; upsert('Eventi', 'id', ev); }
    });
    return true;
  },

  saveEvent: function (p, token) {
    requireAdmin(token);
    const ev = p.event || {};
    if (!String(ev.title || '').trim() || !ev.date) throw new AppError('Titolo e data sono obbligatori.');
    const row = { id: ev.id || uid(), title: String(ev.title).trim(), date: ev.date, time: ev.time || '', notes: ev.notes || '', needs: ev.needs || {} };
    upsert('Eventi', 'id', row);
    return row;
  },

  deleteEvent: function (p, token) {
    requireAdmin(token);
    deleteWhere('Eventi', function (x) { return x.id === p.id; });
    deleteWhere('Turni', function (x) { return x.eventId === p.id; });
    return true;
  },

  saveAssignment: function (p, token) {
    const me = requireUser(token);
    const a = p.assignment || {};
    const all = readTable('Turni').rows;
    const existing = all.filter(function (x) { return x.id === a.id; })[0];
    const next = Object.assign({}, existing || {}, a);
    next.id = existing ? existing.id : uid();
    next.presence = a.presence !== undefined ? a.presence : (existing ? existing.presence : '');
    const event = readTable('Eventi').rows.filter(function (e) { return e.id === next.eventId; })[0];
    checkAssignment(me, next, existing, event, all, today());
    const row = { id: next.id, eventId: next.eventId, roleId: next.roleId, userId: next.userId, status: next.status, presence: next.presence || '' };
    upsert('Turni', 'id', row);
    return row;
  },

  deleteAssignment: function (p, token) {
    const me = requireUser(token);
    const existing = readTable('Turni').rows.filter(function (x) { return x.id === p.id; })[0];
    const event = existing && readTable('Eventi').rows.filter(function (e) { return e.id === existing.eventId; })[0];
    if (!me.isAdmin) {
      if (!existing || existing.userId !== me.id) throw new AppError('Puoi gestire solo i tuoi turni.');
      if (event && event.date < today()) throw new AppError('Non puoi modificare turni passati.');
    }
    deleteWhere('Turni', function (x) { return x.id === p.id; });
    return true;
  },
};

/* Stesse regole di js/data/rules.js */
function checkAssignment(me, next, existing, event, assignments, todayIso) {
  if (!event) throw new AppError('Evento non trovato.');
  const need = Number((event.needs || {})[next.roleId] || 0);
  if (!need) throw new AppError('Questo ruolo non è previsto per l\'evento.');
  const others = assignments.filter(function (a) { return a.eventId === next.eventId && a.roleId === next.roleId && a.id !== next.id; });
  if (others.some(function (a) { return a.userId === next.userId; })) throw new AppError('Questa persona è già in turno per questo ruolo.');
  const active = others.filter(function (a) { return a.status !== STATUS.RIFIUTATO; });
  const wasFree = !existing || existing.status === STATUS.RIFIUTATO;
  if (wasFree && next.status !== STATUS.RIFIUTATO && active.length >= need) throw new AppError('I posti per questo ruolo sono già coperti.');
  if (me.isAdmin) return;
  if (event.date < todayIso) throw new AppError('Non puoi modificare turni passati.');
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

function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username, isAdmin: u.isAdmin, roleIds: u.roleIds, active: u.active, avatar: u.avatar || '' };
}

/* ---------- Accesso alle schede ---------- */

function sheet(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new AppError('Manca la scheda "' + name + '": esegui setup().');
  return sh;
}

function decode(name, obj) {
  if (name === 'Utenti') {
    obj.isAdmin = obj.isAdmin === '1';
    obj.active = obj.active === '1';
    obj.roleIds = obj.roleIds ? obj.roleIds.split(',') : [];
  }
  if (name === 'Eventi') obj.needs = obj.needs ? JSON.parse(obj.needs) : {};
  return obj;
}

function encode(name, obj) {
  return TABLES[name].map(function (h) {
    const v = obj[h];
    if (name === 'Utenti' && (h === 'isAdmin' || h === 'active')) return v ? '1' : '0';
    if (name === 'Utenti' && h === 'roleIds') return (v || []).join(',');
    if (name === 'Eventi' && h === 'needs') return JSON.stringify(v || {});
    return v === undefined || v === null ? '' : String(v);
  });
}

function readTable(name) {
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
  return { sheet: sh, rows: rows };
}

function upsert(name, key, obj) {
  const t = readTable(name);
  const found = t.rows.filter(function (r) { return r[key] === obj[key]; })[0];
  const values = [encode(name, obj)];
  if (found) t.sheet.getRange(found._row, 1, 1, values[0].length).setNumberFormat('@').setValues(values);
  else t.sheet.getRange(t.sheet.getLastRow() + 1, 1, 1, values[0].length).setNumberFormat('@').setValues(values);
}

function deleteWhere(name, pred) {
  const t = readTable(name);
  t.rows.filter(pred).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; })
    .forEach(function (row) { t.sheet.deleteRow(row); });
}

/* ---------- Varie ---------- */

function uid() { return Utilities.getUuid(); }

function today() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Rome', 'yyyy-MM-dd');
}

function hash(password, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + password, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16); })
    .map(function (h) { return h.length === 1 ? '0' + h : h; }).join('');
}
