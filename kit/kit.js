/* =====================================================================
   KIT GRAFICO «gestionale» — movimento e comportamenti (senza librerie)
   Includere dopo kit.css:  <script src="kit.js"></script>  →  window.KIT
   Tutto quello che si anima usa solo transform/opacity e si ferma quando non si vede.
   ===================================================================== */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // formattatori creati una volta sola: toLocaleString ne crea uno nuovo a ogni chiamata (lento nei numeri che contano)
  const NF = {}; const nf = d => NF[d] || (NF[d] = new Intl.NumberFormat('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const num = (n, d = 0) => nf(d).format(+n || 0);
  const eur = n => (+n || 0).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });

  // ---------- titoli con le parole che salgono una dopo l'altra ----------
  const words = t => String(t).split(/(\s+)/).map((w, i) => /^\s+$/.test(w) ? w : `<span class="word" style="--i:${i >> 1}">${esc(w)}</span>`).join('');

  // ---------- numeri che contano fino al valore (curva «expo») ----------
  const tween = (ms, fn, done) => { if (reduce) { fn(1); done && done(); return; } const t0 = performance.now(); const f = now => { const t = Math.min(1, (now - t0) / ms), e = t === 1 ? 1 : 1 - Math.pow(2, -10 * t); fn(e); t < 1 ? requestAnimationFrame(f) : done && done(); }; requestAnimationFrame(f); };
  function count(root = document) {
    $$('[data-count]', root).forEach(el => { const to = +el.dataset.count || 0, d = +el.dataset.dec || 0; if (!to) { el.textContent = num(0, d); return; } let last = ''; tween(1100, e => { const t = num(to * e, d); if (t !== last) { last = t; el.textContent = t; } }); });
    $$('[data-eur]', root).forEach(el => { const to = +el.dataset.eur || 0; el.innerHTML = '<span class="int"></span><span class="cents" style="opacity:.55"></span> €'; const a = el.firstChild, c = a.nextSibling;
      tween(1500, e => { const t = num(to * e, 2), i = t.lastIndexOf(','); a.textContent = t.slice(0, i); c.textContent = t.slice(i); }); });
  }

  // ---------- sezioni che compaiono scorrendo (.rv → .go), con sicurezza ----------
  // le pagine si ridisegnano spesso: un solo gruppo di ascoltatori per tutta l'app (prima se ne aggiungeva uno a ogni pagina)
  let rvRoot = null, rvShow = null, rvT = 0;
  const rvSweep = () => { if (!rvRoot || !rvRoot.isConnected) return; const H = innerHeight; $$('.rv:not(.go)', rvRoot).forEach(x => { const r = x.getBoundingClientRect(); if (r.top < H && r.bottom > 0) { rvIO && rvIO.unobserve(x); rvShow(x); } }); };
  let rvIO = null;
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(rvSweep, 400); });
  addEventListener('scroll', () => { clearTimeout(rvT); rvT = setTimeout(rvSweep, 700); }, { passive: true });
  function reveal(root = document, onShow) {
    const page = root === document ? document.body : root; page.classList.add('io');
    const show = x => { if (x.classList.contains('go')) return; x.classList.add('go'); count(x); onShow && onShow(x); };
    const items = $$('.rv', root);
    if (!('IntersectionObserver' in window) || reduce) { items.forEach(show); return; }
    if (rvIO) rvIO.disconnect();
    rvRoot = root; rvShow = show;
    // le sezioni che entrano insieme partono nello stesso fotogramma, scalate con un ritardo CSS:
    // un solo ricalcolo dello stile invece di uno per sezione
    const io = rvIO = new IntersectionObserver(es => { const vis = es.filter(e => e.isIntersecting).map(e => e.target); if (!vis.length) return;
      vis.forEach(x => io.unobserve(x));
      requestAnimationFrame(() => vis.forEach((x, k) => { const d = Math.min(k, 8) * 60; x.style.setProperty('--rv-d', d + 'ms'); if (x.classList.contains('go')) return; x.classList.add('go'); setTimeout(() => { count(x); onShow && onShow(x); }, d); })); },
    { rootMargin: '0px 0px -8% 0px', threshold: .08 });
    items.forEach(x => io.observe(x));
    // ciò che è già sullo schermo compare comunque (scheda in sottofondo, scorrimenti bruschi)
    setTimeout(rvSweep, 2500);
  }

  // ---------- menu: la bolla scorre sotto la voce attiva ----------
  function navSync(nav = $('.nav')) {
    if (!nav) return; let b = $('.nav-bubble', nav); if (!b) { b = document.createElement('span'); b.className = 'nav-bubble'; nav.prepend(b); }
    const on = $('.nav-tab.on', nav); if (!on) { b.classList.remove('in'); return; }
    b.style.width = on.offsetWidth + 'px'; b.style.height = on.offsetHeight + 'px'; b.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`; requestAnimationFrame(() => b.classList.add('in'));
  }
  addEventListener('resize', () => navSync());

  // ---------- cambio pagina: dissolvenza + scorrimento con direzione (niente View Transitions) ----------
  const scr = {}; let curKey = '';
  function page(main, key, html, back = false) {
    if (curKey) scr[curKey] = scrollY;
    main.innerHTML = html;
    // entrata con le Web Animations: nessun ricalcolo forzato dell'impaginazione (prima: offsetWidth)
    if (!reduce && curKey && curKey !== key && main.animate) { if (main.__pg) main.__pg.cancel();
      main.__pg = main.animate([{ opacity: 0, transform: `translate3d(${back ? -12 : 12}px, 0, 0)` }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.16, 1, .3, 1)' }); }
    if (curKey !== key) scrollTo(0, back ? (scr[key] || 0) : 0);   // tornando indietro si ritrova il punto dell'elenco
    curKey = key; labels(main); navSync();
  }

  // ---------- luce che segue il puntatore sulle schede .kp / .tile ----------
  function spotlight(root = document) {
    if (!matchMedia('(hover: hover)').matches) return; let raf = 0, last = null;
    root.addEventListener('pointermove', e => { const c = e.target.closest && e.target.closest('.kp, .tile'); if (!c) return; last = [c, e.clientX, e.clientY];
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const [el, x, y] = last, r = el.getBoundingClientRect(); el.style.setProperty('--mx', (x - r.left).toFixed(0) + 'px'); el.style.setProperty('--my', (y - r.top).toFixed(0) + 'px'); }); }, { passive: true });
  }

  // ---------- mini-grafici delle schede numeriche ----------
  const bars = (vals, labelsFn = i => '', unit = ['', '']) => { const m = Math.max(1, ...vals), t = vals.reduce((a, b) => a + b, 0);
    return `<span class="kp-viz kbars">${vals.map((v, i) => `<i class="${i === vals.length - 1 ? 'now' : ''}${v ? '' : ' zero'}" style="--f:${v ? Math.max(.14, v / m).toFixed(2) : 0};--i:${i}" data-t="${esc(labelsFn(i))} · ${v} ${v === 1 ? unit[0] : unit[1]}"></i>`).join('')}<em>${t ? num(t) + ' in ' + vals.length + ' sett.' : 'nessuno'}</em></span>`; };
  const segs = (n, tot, unit = '') => { const T = Math.max(tot, n), S = Math.min(T, 14) || 1, f = T ? Math.round(n / T * S) : 0;
    return `<span class="kp-viz segs" style="--n:${S}">${Array.from({ length: S }, (_, i) => `<i class="${i < f ? 'on' : ''}" style="--i:${i}"></i>`).join('')}<em>${T ? `${num(n)} su ${num(T)} ${unit}` : 'nessun dato'}</em></span>`; };
  function barCaptions(root = document) { $$('.kp-viz.kbars', root).forEach(v => { if (v.__bc) return; v.__bc = 1; const em = $('em', v), def = em.textContent;
    v.addEventListener('pointerover', e => { const i = e.target.closest('i[data-t]'); if (!i) return; $$('i.hot', v).forEach(x => x.classList.remove('hot')); i.classList.add('hot'); em.textContent = i.dataset.t; });
    v.addEventListener('pointerleave', () => { $$('i.hot', v).forEach(x => x.classList.remove('hot')); em.textContent = def; }); }); }

  // ---------- tabelle: etichette per la vista a schede del telefono ----------
  function labels(root = document) { $$('table.tbl', root).forEach(t => { const H = $$('thead th', t).map(th => th.textContent.trim()); $$('tbody tr', t).forEach((tr, n) => { tr.style.setProperty('--n', Math.min(n, 20)); [...tr.children].forEach((td, i) => { if (!td.dataset.label && H[i]) td.dataset.label = H[i]; }); }); }); }

  // ---------- «Mostra tutti» nelle schede (niente scorrimento interno) ----------
  document.addEventListener('click', e => { const b = e.target.closest('[data-cmore]'); if (b) { e.stopPropagation(); b.closest('.card').classList.toggle('all'); } });

  // ---------- notifiche e attesa ----------
  // notifica: annunciata anche dai lettori di schermo, si chiude con un tocco
  const ICON_OK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6.5 12.5 3.6 3.6 7.4-8"/></svg>';
  const ICON_ERR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7.5v5.5M12 16.6v.1"/><circle cx="12" cy="12" r="9"/></svg>';
  let toastT = 0;
  function toast(m, err) {
    $$('.toast').forEach(t => { t.classList.add('out'); setTimeout(() => t.remove(), 260); });
    const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.setAttribute('role', err ? 'alert' : 'status');
    t.innerHTML = `<i class="toast-i">${err ? ICON_ERR : ICON_OK}</i><span></span>`; $('span', t).textContent = m; document.body.appendChild(t);
    const close = () => { if (t.classList.contains('out')) return; t.classList.add('out'); setTimeout(() => t.remove(), 320); };
    t.addEventListener('click', close);
    clearTimeout(toastT); toastT = setTimeout(close, Math.min(7000, 2600 + m.length * 35));
  }
  function busy(m) { let b = $('.busy'); if (!m) { if (b) { b.classList.add('out'); setTimeout(() => b.remove(), 220); } return; }
    if (b && b.classList.contains('out')) { b.remove(); b = null; }
    if (!b) { b = document.createElement('div'); b.className = 'busy'; b.setAttribute('role', 'status'); b.setAttribute('aria-live', 'polite'); b.innerHTML = '<div><i class="ring"></i><span></span></div>'; document.body.appendChild(b); } $('span', b).textContent = m; }

  // finestra: si apre e si chiude con un movimento morbido, tiene il fuoco al suo interno,
  // Esc chiude solo quella in primo piano, alla chiusura il fuoco torna dove era
  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const lockScroll = () => document.documentElement.classList.toggle('dlg-open', !!$('.dlg:not(.out)'));
  let dlgN = 0;
  function dialog(html, onClick) {
    const opener = document.activeElement;
    const d = document.createElement('div'); d.className = 'dlg'; d.innerHTML = html; document.body.appendChild(d);
    const panel = d.firstElementChild; const h = panel && $('h3, h2', panel);
    if (panel) { panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.tabIndex = -1;
      if (h) { h.id = h.id || 'dlg-t' + (++dlgN); panel.setAttribute('aria-labelledby', h.id); } else panel.setAttribute('aria-label', (panel.textContent || '').trim().slice(0, 80)); }
    const gone = () => Element.prototype.remove.call(d);
    d.remove = () => {
      if (d.classList.contains('out') || !d.isConnected) return;
      removeEventListener('keydown', key, true);
      d.classList.add('out'); lockScroll();
      if (opener && opener.isConnected && typeof opener.focus === 'function' && !$('.dlg:not(.out)')) { try { opener.focus({ preventScroll: true }); } catch { } }
      if (reduce) gone(); else setTimeout(gone, matchMedia('(max-width: 560px)').matches ? 300 : 200);
    };
    const key = e => {
      const top = $$('.dlg:not(.out)').pop(); if (top !== d) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); d.remove(); return; }
      if (e.key !== 'Tab' || !panel) return;
      const f = $$(FOCUSABLE, panel).filter(x => x.offsetParent !== null || x === document.activeElement); if (!f.length) { e.preventDefault(); panel.focus(); return; }
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    addEventListener('keydown', key, true);
    d.addEventListener('click', e => { if (d.classList.contains('out')) return; if (e.target === d || e.target.closest('[data-x]')) d.remove(); else onClick && onClick(e, d); });
    lockScroll();
    if (panel && !panel.contains(document.activeElement)) { try { panel.focus({ preventScroll: true }); } catch { } }
    return d;
  }

  // ---------- trascina qui i file ----------
  function dropFiles(onFiles, text = 'Rilascia qui i file') {
    let z = $('.dropzone'); if (!z) { z = document.createElement('div'); z.className = 'dropzone'; z.innerHTML = `<div>${esc(text)}</div>`; document.body.appendChild(z); }
    let n = 0; const has = e => !$('.dlg') && [...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files');
    addEventListener('dragenter', e => { if (!has(e)) return; e.preventDefault(); n++; document.body.classList.add('dragging'); });
    addEventListener('dragover', e => { if (has(e)) e.preventDefault(); });
    addEventListener('dragleave', e => { if (!has(e)) return; if (--n <= 0) { n = 0; document.body.classList.remove('dragging'); } });
    addEventListener('drop', e => { if (!has(e)) return; e.preventDefault(); n = 0; document.body.classList.remove('dragging'); onFiles([...e.dataTransfer.files]); });
  }

  // ---------- animazioni continue in pausa quando non si vedono ----------
  function pauseOffscreen(el) { if (!el || !('IntersectionObserver' in window)) return; const set = v => { el.classList.toggle('still', !v); $$('svg', el).forEach(s => { try { v ? s.unpauseAnimations() : s.pauseAnimations(); } catch { } }); };
    let vis = true; new IntersectionObserver(es => { vis = es[es.length - 1].isIntersecting; set(vis && !document.hidden); }, { rootMargin: '80px' }).observe(el);
    document.addEventListener('visibilitychange', () => set(vis && !document.hidden)); }

  // ---------- nuova versione pubblicata: ricarica da sola (GitHub Pages tiene la pagina in cache 10 minuti) ----------
  function autoUpdate(file = 'app.js') {
    const re = new RegExp(file.replace('.', '\\.') + '\\?v=(\\d+)'), mine = (([...document.scripts].map(s => s.src).find(s => re.test(s)) || '').match(/v=(\d+)/) || [])[1];
    let last = 0; const check = async () => { if (!mine || Date.now() - last < 60000) return; last = Date.now();
      try { const h = await fetch('index.html?nc=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.text() : ''); const v = (h.match(re) || [])[1];
        if (v && v !== mine && sessionStorage.getItem('kit_rel') !== v) { sessionStorage.setItem('kit_rel', v); if ($('.dlg, .busy')) return toast('È disponibile una versione nuova: ricarica la pagina'); location.replace(location.pathname + '?v=' + v + location.hash); } } catch { } };
    setTimeout(check, 1500); document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); }); setInterval(check, 15 * 60000);
    if (/[?&]v=\d+/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
  }

  // ---------- niente zoom della pagina sul telefono (tranne dove serve, es. una mappa) ----------
  function noZoom(allow = '.it2, [data-zoom]') {
    const ok = e => e.target && e.target.closest && e.target.closest(allow);
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => { if (!ok(e)) e.preventDefault(); }, { passive: false }));
    document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !ok(e)) e.preventDefault(); }, { passive: false });
    let last = 0; document.addEventListener('touchend', e => { const n = Date.now(); if (n - last < 320 && !ok(e) && !e.target.closest('input, textarea, select')) e.preventDefault(); last = n; }, { passive: false });
  }

  // ---------- app installabile (PWA): service worker + pulsante «Installa app» ----------
  function pwa({ button = '#inst', sw = 'sw.js', name = 'l\'app', icon = 'icone/icona-192.png' } = {}) {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) addEventListener('load', () => navigator.serviceWorker.register(sw).catch(() => { }));
    const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    document.documentElement.classList.toggle('pwa', standalone());
    const btn = $(button); let bip = null; const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const sync = () => { if (btn) btn.hidden = standalone() || !(bip || ios); };
    addEventListener('beforeinstallprompt', e => { e.preventDefault(); bip = e; sync(); });
    addEventListener('appinstalled', () => { bip = null; sync(); toast('App installata: la trovi tra le tue app'); }); sync();
    if (btn) btn.addEventListener('click', async () => {
      if (bip) { bip.prompt(); const r = await bip.userChoice.catch(() => ({})); if (r && r.outcome === 'accepted') bip = null; sync(); return; }
      dialog(`<div class="box" style="text-align:center;max-width:380px"><img src="${esc(icon)}" alt="" width="72" height="72" style="border-radius:18px;display:block;margin:4px auto 10px"><h3>Installa ${esc(name)}</h3>
        <ol style="text-align:left;display:grid;gap:10px;padding-left:22px"><li>Tocca <b>Condividi</b> nella barra di Safari</li><li>Scegli <b>Aggiungi alla schermata Home</b></li><li>Tocca <b>Aggiungi</b></li></ol><div class="row-btn"><button type="button" class="btn primary" data-x>Ho capito</button></div></div>`);
    });
  }

  window.KIT = { $, $$, esc, num, eur, words, tween, count, reveal, navSync, page, spotlight, bars, segs, barCaptions, labels, toast, busy, dialog, dropFiles, pauseOffscreen, autoUpdate, noZoom, pwa };
})();
