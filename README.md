# Presenze Chiesa

App web installabile (PWA) per organizzare turni e presenze nei servizi della chiesa:
postazione mixer, video, proiezione testi, accoglienza e qualsiasi altro ruolo.

## Cosa fa

- **Splash** con il logo della chiesa all'apertura.
- **Accesso** con nome utente e password. L'amministratore crea gli account delle altre persone e assegna i ruoli.
- **I miei turni**: ognuno vede i propri turni, li conferma o segnala che non può, e si offre per i posti liberi nei suoi ruoli.
- **Calendario**: eventi (es. culto domenicale) con il numero di persone richieste per ogni ruolo. L'amministratore assegna le persone.
- **Presenze** (admin): segna chi era presente o assente e vede il riepilogo per persona.
- **Persone** e **Ruoli** (admin): crea, modifica, disattiva.
- **Eventi ripetuti**: crea in un colpo tutte le domeniche fino a una data.
- **Proposta automatica** dei turni del mese, ruotando le persone in modo equo e saltando chi non c'è.
- **Quando non ci sono**: ognuno segna ferie e giorni liberi; l'amministratore li vede quando assegna.
- **Condividi o stampa** il programma del mese (WhatsApp, copia, PDF).
- **Calendario del telefono**: i propri turni in un file .ics.
- **Email**: promemoria il giorno prima del turno e richiesta di sostituzione a chi ha lo stesso ruolo.
- **Sicurezza**: blocco di 15 minuti dopo 5 password sbagliate, password di almeno 8 caratteri, cambio obbligatorio al primo accesso.
- **Senza linea**: le modifiche restano in coda sul telefono e partono quando torna la linea.
- **Installabile** su telefono e PC, si apre anche senza linea.

## Provarla subito

Di base l'app è in **modalità demo** (`backend: 'local'` in `js/config.js`): i dati di prova restano nel browser.

- Amministratore: `admin` / `admin`
- Utenti di prova: `marco`, `giulia`, `luca`, `sara` con password `demo`

Al primo accesso l'app chiede una password nuova di almeno 8 caratteri.

Per aprirla sul computer serve un piccolo server locale (i service worker non funzionano aprendo il file):

```bash
python3 -m http.server 8080
# poi apri http://localhost:8080
```

## Pubblicarla

È un sito statico: nessuna compilazione. Si pubblica così com'è su GitHub Pages
(Settings > Pages > Deploy from branch > `main` / root), Netlify, Cloudflare Pages o simili.
Per installarla serve HTTPS, che questi servizi danno già.

## Collegare Google Sheets

1. Crea un foglio Google vuoto e apri **Estensioni > Apps Script**.
2. Incolla il contenuto di [`apps-script/Code.gs`](apps-script/Code.gs) e salva.
3. Dal menu delle funzioni scegli `setup` ed eseguila (autorizza l'accesso al foglio e l'invio di email). Crea le schede
   `Utenti`, `Ruoli`, `Eventi`, `Turni`, `Sessioni`, `Assenze`, l'account `admin` / `admin` e il promemoria
   giornaliero delle 18.
4. **Esegui il deployment > Nuovo deployment > Applicazione web**, con "Esegui come: Me" e
   "Chi ha accesso: Chiunque". Copia l'URL che finisce con `/exec`.
5. In `js/config.js` imposta `backend: 'sheets'` e `sheetsUrl: '<URL copiato>'`.
6. Accedi con `admin` / `admin`: l'app chiede subito una password nuova.

### Aggiornare lo script

Ogni volta che cambia `apps-script/Code.gs`: incollalo di nuovo al posto del vecchio, salva, esegui `setup`
una volta, poi **Esegui il deployment > Gestisci deployment > Modifica (matita) > Versione: Nuova versione >
Esegui il deployment**. L'URL resta lo stesso.

Le password nel foglio sono salvate solo come impronta (hash con sale), mai in chiaro.
Non condividere il foglio con chi non deve vedere i dati.

## Struttura

```
index.html              pagina unica dell'app
manifest.webmanifest    dati per l'installazione (nome, icone, colori)
sw.js                   service worker (cache e offline)
kit/                    kit grafico (kit.css, kit.js, font Inter): non modificare
css/app.css             aggiunte all'aspetto, classi con prefisso pc-
js/app.js               interfaccia
js/config.js            scelta del database e impostazioni
js/data/                livello dati sostituibile
  index.js              sceglie l'adattatore
  local.js              dati di prova nel browser
  sheets.js             Google Sheets tramite Apps Script
  rules.js              regole su chi può modificare i turni
apps-script/Code.gs     backend da incollare in Google Apps Script
assets/                 simbolo del logo della chiesa (senza scritta)
icone/                  icone dell'app installabile
```

Per cambiare database in futuro basta scrivere un nuovo adattatore in `js/data/`
con gli stessi metodi di `local.js` e sceglierlo in `js/data/index.js`.

## Grafica

L'aspetto segue il kit grafico «gestionale» (stesso stile del progetto Fischer): testata scura calda,
schede chiare, accento verde acqua, font Inter, animazioni solo con transform e opacity.
A ogni rilascio aumentare il numero `?v=` in `index.html` e `CACHE` in `sw.js`.
