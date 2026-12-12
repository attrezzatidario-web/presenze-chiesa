// Livello dati su Google Sheets: parla con la Web App di Google Apps Script
// (codice in apps-script/Code.gs). Stessa interfaccia di local.js.
const TOKEN_KEY = 'presenze.sheets.token';
const TIMEOUT_MS = 20000;

// errore di rete (niente linea, nessuna risposta): la modifica resta in coda e si riprova
export class NetError extends Error {
  constructor(msg) { super(msg); this.net = true; }
}

export function createSheetsAdapter(url) {
  if (!url) throw new Error('Manca l\'indirizzo della Web App Google (sheetsUrl in js/config.js).');

  async function call(action, payload = {}) {
    if (navigator.onLine === false) throw new NetError('Sei senza linea: la modifica verrà inviata appena torna.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      // Corpo in text/plain: evita la richiesta preliminare CORS che Apps Script non gestisce.
      res = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ action, token: localStorage.getItem(TOKEN_KEY) || '', payload }),
        signal: ctrl.signal,
      });
    } catch {
      throw new NetError(ctrl.signal.aborted ? 'Il foglio Google non risponde: riprovo tra poco.' : 'Nessuna connessione con il foglio Google.');
    } finally {
      clearTimeout(timer);
    }
    let data;
    try {
      data = await res.json();
    } catch {
      // Google a volte risponde con una pagina di errore invece dei dati
      throw new NetError('Il foglio Google non risponde correttamente: riprovo tra poco.');
    }
    if (!data.ok) {
      if (data.code === 'AUTH') localStorage.removeItem(TOKEN_KEY);
      const err = new Error(data.error || 'Errore del server.');
      err.code = data.code || '';
      throw err;
    }
    return data.result;
  }

  return {
    mode: 'sheets',
    async init() {},
    call,
    async login(username, password) {
      const { token, user } = await call('login', { username, password });
      localStorage.setItem(TOKEN_KEY, token);
      return user;
    },
    async logout() {
      try { await call('logout'); } finally { localStorage.removeItem(TOKEN_KEY); }
    },
    async me() {
      if (!localStorage.getItem(TOKEN_KEY)) return null;
      try { return await call('me'); } catch { return null; }
    },
    changePassword: (oldPassword, newPassword) => call('changePassword', { oldPassword, newPassword }),
    loadAll: (opts = {}) => call('loadAll', opts),
  };
}
