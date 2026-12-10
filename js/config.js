// Configurazione dell'app.
// backend: 'local'  -> dati di prova salvati solo in questo browser (per provare l'app)
//          'sheets' -> dati su Google Sheets tramite lo script in apps-script/Code.gs
export const CONFIG = {
  appName: 'Presenze Chiesa',
  backend: 'local',
  sheetsUrl: '', // URL della Web App di Google Apps Script (finisce con /exec)
  splashMs: 1400, // durata minima dello splash con il logo
};
