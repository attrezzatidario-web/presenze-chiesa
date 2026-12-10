import { CONFIG } from '../config.js';
import { createLocalAdapter } from './local.js';
import { createSheetsAdapter } from './sheets.js';

// Unico punto in cui si sceglie il database: per cambiarlo basta un nuovo adattatore
// con gli stessi metodi (login, loadAll, saveUser, saveEvent, saveAssignment, ...).
export function createApi() {
  if (CONFIG.backend === 'sheets') return createSheetsAdapter(CONFIG.sheetsUrl);
  return createLocalAdapter();
}
