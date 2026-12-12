/* Service worker: rende l'app installabile, la apre subito e anche senza linea.
   - pagina e file senza ?v=…: prima la rete, ma se non risponde entro pochi secondi
     (segnale debole in chiesa) si usa la copia salvata e la rete aggiorna la copia dopo
   - file con ?v=…: dalla memoria
   - Google Apps Script (altro dominio): mai in memoria */
const CACHE = 'presenze-chiesa-v22';
const WAIT_MS = 2500;
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'icone/icona-192.png', 'icone/icona-512.png', 'assets/logo.png', 'assets/grana.png', 'assets/oro/logo-ring.png', 'assets/oro/logo-flame.png', 'assets/oro/logo-pl.png', 'assets/oro/logo-pr.png', 'assets/oro/logo-base.png',
  'kit/kit.css?v=22', 'css/app.css?v=22', 'kit/kit.js?v=22', 'js/app.js?v=22', 'js/config.js', 'js/util.js', 'js/morph.js', 'js/avatar.js', 'js/data/index.js', 'js/data/local.js', 'js/data/sheets.js', 'js/data/rules.js',
  'assets/font/inter-regular.woff2', 'assets/font/inter-semibold.woff2', 'assets/font/inter-bold.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(K => Promise.all(K.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const tooOld = async () => { const c = await caches.open(CACHE), K = await c.keys(); if (K.length > 160) await Promise.all(K.slice(0, K.length - 160).map(k => c.delete(k))); };
const later = ms => new Promise(r => setTimeout(r, ms));

// rete con tempo massimo: se tarda e c'è una copia salvata, si usa la copia
async function netOrCache(e, net, hit) {
  if (!hit) return net;
  const fast = await Promise.race([net.catch(() => null), later(WAIT_MS).then(() => null)]);
  if (fast && fast.ok) return fast;
  e.waitUntil(net.catch(() => {})); // la copia si aggiorna quando la rete risponde
  return hit;
}

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (r.mode === 'navigate' || u.pathname.endsWith('/index.html') || u.pathname.endsWith('/')) {
    // il controllo delle versioni nuove (index.html?nc=…) va sempre in rete
    if (u.searchParams.has('nc')) return;
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      const hit = (await c.match('index.html')) || (await c.match('./'));
      const net = fetch(r, { cache: 'no-store' }).then(n => { if (n.ok) c.put('index.html', n.clone()); return n; });
      try { return await netOrCache(e, net, hit); } catch { return hit || Response.error(); }
    })());
    return;
  }
  const versioned = /[?&]v=\d+/.test(u.search);
  e.respondWith((async () => {
    const c = await caches.open(CACHE), hit = await c.match(r);
    if (hit && versioned) return hit;
    const net = fetch(r).then(n => { if (n.ok) { c.put(r, n.clone()); tooOld(); } return n; });
    try { return await netOrCache(e, net, hit); } catch { return hit || Response.error(); }
  })());
});
