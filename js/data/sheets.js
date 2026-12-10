// Livello dati su Google Sheets: parla con la Web App di Google Apps Script
// (codice in apps-script/Code.gs). Stessa interfaccia di local.js.
const TOKEN_KEY = 'presenze.sheets.token';

export function createSheetsAdapter(url) {
  if (!url) throw new Error('Manca l\'indirizzo della Web App Google (sheetsUrl in js/config.js).');

  async function call(action, payload = {}) {
    let res;
    try {
      // Corpo in text/plain: evita la richiesta preliminare CORS che Apps Script non gestisce.
      res = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ action, token: localStorage.getItem(TOKEN_KEY) || '', payload }),
      });
    } catch {
      throw new Error('Nessuna connessione con il foglio Google. Controlla la rete.');
    }
    const data = await res.json();
    if (!data.ok) {
      if (data.code === 'AUTH') localStorage.removeItem(TOKEN_KEY);
      throw new Error(data.error || 'Errore del server.');
    }
    return data.result;
  }

  return {
    mode: 'sheets',
    async init() {},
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
    loadAll: () => call('loadAll'),
    saveUser: (user, password) => call('saveUser', { user, password }),
    deleteUser: (id) => call('deleteUser', { id }),
    saveAvatar: (userId, avatar) => call('saveAvatar', { userId, avatar }),
    saveRole: (role) => call('saveRole', { role }),
    deleteRole: (id) => call('deleteRole', { id }),
    saveEvent: (event) => call('saveEvent', { event }),
    deleteEvent: (id) => call('deleteEvent', { id }),
    saveAssignment: (assignment) => call('saveAssignment', { assignment }),
    deleteAssignment: (id) => call('deleteAssignment', { id }),
  };
}
