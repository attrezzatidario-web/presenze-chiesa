/* Aggiornamento "chirurgico" della pagina.
   Quando i dati cambiano (un salvataggio, l'aggiornamento in sottofondo) la pagina non viene
   ricostruita da zero: si cambiano solo i pezzi diversi. Così restano al loro posto il testo
   che si sta scrivendo, il fuoco della tastiera, le schede aperte con «Mostra tutti», e i
   cambi di stato si animano (colori, barre, selezioni) invece di saltare. */

// classi aggiunte dal browser dopo il disegno: non vanno tolte
const KEEP = ['go', 'all', 'hot', 'nofx'];

function sameKind(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return false;
  if (a.nodeType !== 1) return true;
  // elementi con un'identità (id o data-key) si riusano solo se è la stessa
  return (a.id || '') === (b.id || '') && (a.getAttribute('data-key') || '') === (b.getAttribute('data-key') || '');
}

function syncAttrs(o, n) {
  for (const { name, value } of [...n.attributes]) {
    if (name === 'class') {
      const keep = KEEP.filter((k) => o.classList.contains(k) && !n.classList.contains(k));
      const v = keep.length ? `${value} ${keep.join(' ')}` : value;
      if (o.getAttribute('class') !== v) o.setAttribute('class', v);
    } else if (o.getAttribute(name) !== value) {
      o.setAttribute(name, value);
    }
  }
  for (const { name } of [...o.attributes]) {
    if (n.hasAttribute(name) || name === 'data-label') continue;
    if (name === 'class' && KEEP.some((k) => o.classList.contains(k))) continue;
    // ritardo d'entrata messo dal codice: resta, toglierlo non cambia nulla ma costringe a ridisegnare
    if (name === 'style' && /^--rv-d:[^;]*;?$/.test(o.getAttribute('style').trim())) continue;
    o.removeAttribute(name);
  }
}

// campi: il valore scritto dalla persona resta, a meno che il dato salvato sia cambiato
function syncField(o, n) {
  const focused = o === document.activeElement;
  if (o.tagName === 'INPUT') {
    if (o.type === 'checkbox' || o.type === 'radio') {
      if (!focused) o.checked = n.hasAttribute('checked');
    } else if (!focused && o.getAttribute('value') !== n.getAttribute('value')) {
      o.value = n.getAttribute('value') ?? '';
    }
  }
}

function syncChildren(from, to) {
  const a = [...from.childNodes];
  const b = [...to.childNodes];
  for (let i = 0; i < b.length; i++) {
    const n = b[i];
    const o = a[i];
    if (!o) { from.appendChild(n); continue; }
    if (!sameKind(o, n)) { from.replaceChild(n, o); continue; }
    if (o.nodeType === 3 || o.nodeType === 8) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; continue; }
    morphEl(o, n);
  }
  for (let i = b.length; i < a.length; i++) a[i].remove();
}

function morphEl(o, n) {
  if (o.tagName === 'INPUT') {
    const focused = o === document.activeElement;
    const before = o.getAttribute('value');
    syncField(o, n);
    syncAttrs(o, n);
    // chi sta scrivendo non perde nulla: il confronto riparte dal valore di prima
    if (focused) { if (before === null) o.removeAttribute('value'); else o.setAttribute('value', before); }
    return;
  }
  syncAttrs(o, n);
  if (o.tagName === 'TEXTAREA') return;
  // la scelta del menu a tendina va letta prima: i nodi nuovi vengono spostati nella pagina
  const sel = o.tagName === 'SELECT' ? [...n.querySelectorAll('option')].findIndex((x) => x.hasAttribute('selected')) : -1;
  syncChildren(o, n);
  if (o.tagName === 'SELECT' && o !== document.activeElement) o.selectedIndex = Math.max(0, sel);
}

/** Porta il contenuto di `root` a essere uguale a `html`, toccando solo ciò che cambia. */
export function morph(root, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  syncChildren(root, tpl.content);
}
