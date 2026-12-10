/* Service worker (modello del kit grafico): rende l'app installabile, la apre subito e anche senza linea.
   - pagina: prima la rete (versione sempre aggiornata), se manca la linea l'ultima salvata
   - file con ?v=…: dalla memoria; gli altri file: prima la rete, se manca la linea la memoria
   - Google Apps Script (altro dominio): mai in memoria */
const CACHE = 'presenze-chiesa-v11';
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'icone/icona-192.png', 'icone/icona-512.png', 'assets/logo.png', 'assets/logo-ring.png', 'assets/logo-flame.png', 'assets/logo-pl.png', 'assets/logo-pr.png', 'assets/logo-base.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(K => Promise.all(K.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const tooOld = async () => { const c = await caches.open(CACHE), K = await c.keys(); if (K.length > 160) await Promise.all(K.slice(0, K.length - 160).map(k => c.delete(k))); };
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (r.mode === 'navigate' || u.pathname.endsWith('/index.html') || u.pathname.endsWith('/')) {
    e.respondWith((async () => {
      try { const n = await fetch(r, { cache: 'no-store' }); if (n.ok && r.mode === 'navigate') { const c = await caches.open(CACHE); c.put('index.html', n.clone()); } return n; }
      catch { return (await caches.match('index.html')) || (await caches.match('./')) || Response.error(); }
    })());
    return;
  }
  const versioned = /[?&]v=\d+/.test(u.search);
  e.respondWith((async () => {
    const c = await caches.open(CACHE), hit = await c.match(r);
    const net = fetch(r).then(n => { if (n.ok) { c.put(r, n.clone()); tooOld(); } return n; });
    if (hit && versioned) return hit;
    // file senza versione (es. js/config.js): prima la rete, così le modifiche arrivano subito
    try { return await net; } catch { return hit || Response.error(); }
  })());
});
