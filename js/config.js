// Configurazione dell'app.
// backend: 'local'  -> dati di prova salvati solo in questo browser (per provare l'app)
//          'sheets' -> dati su Google Sheets tramite lo script in apps-script/Code.gs
export const CONFIG = {
  appName: 'Presenze Chiesa',
  backend: 'sheets',
  sheetsUrl: 'https://script.google.com/macros/s/AKfycbzFn2G2yIUoPAxi5hXKesvK_nVzbOEYG04qOY4f9EXHoV9Uheza6AorO8sI6ruydV1S/exec', // URL della Web App di Google Apps Script (finisce con /exec)
  splashMs: 2350, // durata dello splash: il logo si compone (tocca per saltare)
};
