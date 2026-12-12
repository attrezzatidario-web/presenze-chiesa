// Avatar personalizzabili: solo il viso, disegnato in SVG.
// Un avatar è salvato come testo corto, per esempio "sk2.fs0.hs3.hc1.ey0.br0.mo0.fh0.gl0.ck0.bg2.sh1".

export const SKIN = ['#f9dcc8', '#f2c4a2', '#e2a97f', '#c98a5c', '#9c6644', '#6f452b'];
export const HAIR_C = ['#1d1916', '#3a2a20', '#62402a', '#93643a', '#d4ac66', '#b4532c', '#a8a29b', '#ebe6df'];
export const BG = ['#eadfd2', '#d6e7e2', '#dfe3f1', '#ecdbe6', '#f1e4c8', '#d9e8cf', '#2f251d', '#14917f'];
export const SHIRT = ['#2f251d', '#14917f', '#3b6fd8', '#c55a44', '#e9e3dc', '#6b5b95'];

// voci dell'editor: chiave, titolo, numero di varianti (o palette di colori), nomi
export const PARTS = [
  { k: 'sk', label: 'Carnagione', colors: SKIN },
  { k: 'fs', label: 'Viso', names: ['Ovale', 'Rotondo', 'Squadrato'] },
  { k: 'hs', label: 'Capelli', names: ['Corti', 'Riga laterale', 'Ciuffo', 'Rasati', 'Ricci', 'Afro', 'Lunghi', 'Lunghi mossi', 'Caschetto', 'Chignon', 'Calvo'] },
  { k: 'hc', label: 'Colore capelli', colors: HAIR_C },
  { k: 'br', label: 'Sopracciglia', names: ['Naturali', 'Folte', 'Arcuate', 'Sottili'] },
  { k: 'ey', label: 'Occhi', names: ['Classici', 'Sorridenti', 'Grandi', 'Rilassati', 'Occhiolino'] },
  { k: 'mo', label: 'Bocca', names: ['Sorriso', 'Sorriso aperto', 'Seria', 'Leggero', 'Risata'] },
  { k: 'fh', label: 'Barba', names: ['Nessuna', 'Accenno', 'Baffi', 'Pizzetto', 'Barba corta', 'Barba piena'] },
  { k: 'gl', label: 'Occhiali', names: ['Nessuno', 'Tondi', 'Squadrati', 'Da sole'] },
  { k: 'ck', label: 'Dettagli', names: ['Nessuno', 'Guance rosate', 'Lentiggini'] },
  { k: 'sh', label: 'Maglia', colors: SHIRT },
  { k: 'bg', label: 'Sfondo', colors: BG },
];
const KEYS = PARTS.map((p) => p.k);
const COUNT = Object.fromEntries(PARTS.map((p) => [p.k, (p.colors || p.names).length]));

export const DEFAULT = { sk: 1, fs: 0, hs: 0, hc: 1, br: 0, ey: 0, mo: 0, fh: 0, gl: 0, ck: 0, sh: 0, bg: 0 };

export function parse(str) {
  if (!str) return null;
  const a = { ...DEFAULT };
  String(str).split('.').forEach((t) => {
    const m = /^([a-z]{2})(\d+)$/.exec(t);
    if (m && KEYS.includes(m[1])) a[m[1]] = Math.min(+m[2], COUNT[m[1]] - 1);
  });
  return a;
}
export const stringify = (a) => KEYS.map((k) => k + (a[k] | 0)).join('.');

export function random() {
  const a = {};
  KEYS.forEach((k) => { a[k] = Math.floor(Math.random() * COUNT[k]); });
  if (Math.random() < .6) a.fh = 0;
  if (Math.random() < .6) a.gl = 0;
  if (Math.random() < .5) a.ck = 0;
  if (a.hs === 10 && Math.random() < .7) a.hs = 0;
  return a;
}

// mescola un colore verso il nero (t<0) o il bianco (t>0)
function shade(hex, t) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(t < 0 ? c * (1 + t) : c + (255 - c) * t);
  const r = f(n >> 16), g = f((n >> 8) & 255), b = f(n & 255);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

const HEAD = [
  'M100,43 C126,43 145,62 145,94 C145,124 126,148 100,148 C74,148 55,124 55,94 C55,62 74,43 100,43 Z',
  'M100,44 C128,44 148,64 148,96 C148,126 127,146 100,146 C73,146 52,126 52,96 C52,64 72,44 100,44 Z',
  'M100,43 C126,43 145,58 145,90 L143,114 C140,134 122,148 100,148 C78,148 60,134 57,114 L55,90 C55,58 74,43 100,43 Z',
];

// capelli: [dietro la testa, davanti]
function hair(i, c) {
  const d = shade(c, -.25);
  const f = (p) => `<path d="${p}" fill="${c}"/>`;
  switch (i) {
    case 0: return ['', f('M53,94 C49,52 74,33 101,33 C128,33 152,50 147,94 C144,76 138,66 129,60 C113,66 86,65 70,58 C61,66 56,78 53,94 Z')];
    case 1: return ['', f('M53,96 C47,50 79,31 105,32 C133,34 153,52 147,96 C145,78 140,66 131,60 C117,60 95,56 83,48 C79,60 66,66 58,74 C55,81 54,88 53,96 Z')];
    case 2: return ['', f('M55,90 C49,52 68,30 96,24 C122,19 148,30 149,58 C150,72 148,84 146,92 C142,74 135,63 125,58 C108,62 85,61 70,58 C62,66 58,77 55,90 Z')
      + `<path d="M84,30 C100,22 126,22 140,36" stroke="${shade(c, .18)}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".7"/>`];
    case 3: return ['', `<path d="M56,88 C55,55 77,40 100,40 C123,40 145,55 144,88 C138,67 124,57 100,57 C76,57 62,67 56,88 Z" fill="${c}" opacity=".9"/>`];
    case 4: {
      const pts = [[60, 76], [66, 58], [80, 46], [98, 41], [116, 44], [132, 54], [141, 70], [72, 64], [90, 52], [108, 52], [124, 60]];
      return ['', pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="${c}"/>`).join('')
        + pts.slice(0, 7).map(([x, y]) => `<circle cx="${x - 3}" cy="${y - 4}" r="4" fill="${shade(c, .15)}" opacity=".45"/>`).join('')];
    }
    case 5: {
      const ring = Array.from({ length: 16 }, (_, k) => { const a = Math.PI * (k / 15) * 1.25 - Math.PI * 1.125; return [100 + Math.cos(a) * 60, 84 + Math.sin(a) * 52]; });
      return [`<ellipse cx="100" cy="82" rx="64" ry="54" fill="${c}"/>` + ring.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="14" fill="${c}"/>`).join(''),
        f('M56,86 C58,60 78,50 100,50 C122,50 142,60 144,86 C136,70 120,64 100,64 C80,64 64,70 56,86 Z')];
    }
    case 6: return [f('M45,98 C42,44 72,29 100,29 C128,29 158,44 155,98 L159,176 Q100,188 41,176 Z'),
      f('M53,104 C48,52 74,35 101,35 C128,35 152,52 147,104 C144,80 131,63 106,56 C94,68 73,74 58,86 C55,92 54,98 53,104 Z')];
    case 7: return [f('M45,98 C42,44 72,29 100,29 C128,29 158,44 155,98 C162,118 152,132 160,150 C166,164 154,178 140,176 Q100,186 60,176 C46,178 34,164 40,150 C48,132 38,118 45,98 Z'),
      f('M53,104 C48,52 74,35 101,35 C128,35 152,52 147,104 C144,80 131,63 106,56 C94,68 73,74 58,86 C55,92 54,98 53,104 Z')];
    case 8: return [f('M45,98 C42,44 72,29 100,29 C128,29 158,44 155,98 L156,138 C150,146 140,146 136,140 L64,140 C60,146 50,146 44,138 Z'),
      f('M55,86 C52,50 76,35 100,35 C124,35 148,50 145,86 C128,77 72,77 55,86 Z')];
    case 9: return [`<circle cx="100" cy="34" r="17" fill="${c}"/><circle cx="96" cy="30" r="5.5" fill="${shade(c, .15)}" opacity=".4"/>`,
      f('M55,92 C50,54 74,38 100,38 C126,38 150,54 145,92 C141,74 130,62 112,57 C98,55 82,57 72,62 C63,68 58,78 55,92 Z')
      + `<path d="M76,48 C90,42 110,42 124,48" stroke="${d}" stroke-width="2" fill="none" opacity=".5"/>`];
    default: return ['', ''];
  }
}

function eyes(i) {
  const ink = '#2a1f1a';
  const dot = (x) => `<ellipse cx="${x}" cy="98" rx="4.6" ry="5.6" fill="${ink}"/><circle cx="${x + 1.6}" cy="96" r="1.6" fill="#fff"/>`;
  const arc = (x) => `<path d="M${x - 6},100 Q${x},93 ${x + 6},100" stroke="${ink}" stroke-width="3.2" fill="none" stroke-linecap="round"/>`;
  switch (i) {
    case 1: return arc(82) + arc(118);
    case 2: return [82, 118].map((x) => `<ellipse cx="${x}" cy="98" rx="7.5" ry="7.8" fill="#fff"/><circle cx="${x}" cy="99" r="4.6" fill="${ink}"/><circle cx="${x + 1.8}" cy="97" r="1.7" fill="#fff"/>`).join('');
    case 3: return [82, 118].map((x) => `<path d="M${x - 6},98 Q${x},104 ${x + 6},98 Z" fill="${ink}"/><path d="M${x - 7},97.5 L${x + 7},97.5" stroke="${ink}" stroke-width="2.4" stroke-linecap="round"/>`).join('');
    case 4: return dot(82) + arc(118);
    default: return dot(82) + dot(118);
  }
}

function brows(i, c) {
  const col = shade(c, -.1);
  const s = (p, w) => `<path d="${p}" stroke="${col}" stroke-width="${w}" fill="none" stroke-linecap="round"/>`;
  switch (i) {
    case 1: return s('M73,85 Q82,80 90,84', 5.4) + s('M110,84 Q118,80 127,85', 5.4);
    case 2: return s('M73,87 Q81,77 90,83', 3.4) + s('M110,83 Q119,77 127,87', 3.4);
    case 3: return s('M75,85 Q82,82 89,84', 2.2) + s('M111,84 Q118,82 125,85', 2.2);
    default: return s('M74,86 Q82,81 90,84', 3.6) + s('M110,84 Q118,81 126,86', 3.6);
  }
}

function mouth(i) {
  const ink = '#5a2a22';
  switch (i) {
    case 1: return `<path d="M86,122 Q100,141 114,122 Z" fill="${ink}"/><path d="M88,123 L112,123 L110,127 Q100,129 90,127 Z" fill="#fff"/>`;
    case 2: return `<path d="M90,127 L110,127" stroke="${ink}" stroke-width="3.2" stroke-linecap="round"/>`;
    case 3: return `<path d="M92,125 Q100,130 108,125" stroke="${ink}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
    case 4: return `<path d="M85,121 Q100,146 115,121 Q100,125 85,121 Z" fill="${ink}"/><ellipse cx="100" cy="133" rx="7" ry="4" fill="#e0736b"/>`;
    default: return `<path d="M87,123 Q100,135 113,123" stroke="${ink}" stroke-width="3.4" fill="none" stroke-linecap="round"/>`;
  }
}

function facial(i, c) {
  const beard = 'M57,104 C59,136 79,154 100,154 C121,154 141,136 143,104 C137,118 125,123 117,120 C111,131 89,131 83,120 C75,123 63,118 57,104 Z';
  const must = `<path d="M84,121 C90,114 98,115 100,118 C102,115 110,114 116,121 C110,124 104,122 100,121 C96,122 90,124 84,121 Z" fill="${c}"/>`;
  switch (i) {
    case 1: return `<path d="${beard}" fill="${c}" opacity=".22"/>`;
    case 2: return must;
    case 3: return must + `<path d="M89,134 C91,148 109,148 111,134 C105,138 95,138 89,134 Z" fill="${c}"/>`;
    case 4: return `<path d="${beard}" fill="${c}" opacity=".75"/>` + must;
    case 5: return `<path d="M54,96 C55,142 78,162 100,162 C122,162 145,142 146,96 C138,116 126,123 117,120 C111,131 89,131 83,120 C74,123 62,116 54,96 Z" fill="${c}"/>` + must;
    default: return '';
  }
}

function glasses(i) {
  const fr = '#2a1f1a';
  switch (i) {
    case 1: return `<g fill="none" stroke="${fr}" stroke-width="2.6"><circle cx="82" cy="98" r="12.5"/><circle cx="118" cy="98" r="12.5"/><path d="M94.5,97 Q100,93 105.5,97 M69.5,96 L57,92 M130.5,96 L143,92"/></g>`;
    case 2: return `<g fill="none" stroke="${fr}" stroke-width="2.8"><rect x="68" y="88" width="28" height="20" rx="5"/><rect x="104" y="88" width="28" height="20" rx="5"/><path d="M96,96 Q100,93 104,96 M68,94 L57,91 M132,94 L143,91"/></g>`;
    case 3: return `<g stroke="${fr}" stroke-width="2.6"><path d="M67,89 H97 V100 Q96,110 84,110 Q68,110 67,100 Z M103,89 H133 V100 Q132,110 116,110 Q104,110 103,100 Z" fill="#1d1916" fill-opacity=".86"/><path d="M97,93 Q100,91 103,93 M67,92 L57,90 M133,92 L143,90" fill="none"/></g>`
      + '<path d="M72,93 L80,93 M108,93 L116,93" stroke="#fff" stroke-opacity=".35" stroke-width="2" stroke-linecap="round"/>';
    default: return '';
  }
}

function cheeks(i, skin) {
  if (i === 1) return '<ellipse cx="73" cy="116" rx="8" ry="5" fill="#ff8a8a" opacity=".28"/><ellipse cx="127" cy="116" rx="8" ry="5" fill="#ff8a8a" opacity=".28"/>';
  if (i === 2) {
    const c = shade(skin, -.32);
    return [[72, 110], [77, 114], [70, 116], [80, 109], [128, 110], [123, 114], [130, 116], [120, 109]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.4" fill="${c}" opacity=".75"/>`).join('');
  }
  return '';
}

// id fisso per ogni avatar (ricavato dal suo codice): prima ogni disegno creava id nuovi, così a ogni
// aggiornamento della pagina cambiavano i riferimenti di ritaglio e sfumatura e su iPhone gli avatar lampeggiavano
function stableId(a) {
  const str = KEYS.map((k) => a[k]).join('.');
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return 'pa' + h.toString(36);
}
// disegna l'avatar: restituisce il codice SVG
export function svg(input, { label = '' } = {}) {
  const a = typeof input === 'string' ? parse(input) || DEFAULT : { ...DEFAULT, ...input };
  const id = stableId(a);
  const skin = SKIN[a.sk], skinD = shade(skin, -.14), hc = HAIR_C[a.hc], shirt = SHIRT[a.sh];
  const [hBack, hFront] = hair(a.hs, hc);
  const bgc = BG[a.bg];
  return `<svg viewBox="16 12 168 168" class="pc-avsvg" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>
    <defs><clipPath id="${id}"><circle cx="100" cy="96" r="84"/></clipPath>
      <radialGradient id="${id}g" cx=".5" cy=".3" r=".8"><stop offset="0" stop-color="${shade(bgc, .12)}"/><stop offset="1" stop-color="${shade(bgc, -.06)}"/></radialGradient></defs>
    <g clip-path="url(#${id})">
      <rect width="200" height="200" fill="url(#${id}g)"/>
      ${hBack}
      <path d="M86,128 L86,162 Q100,172 114,162 L114,128 Z" fill="${skinD}"/>
      <path d="M26,204 C30,174 58,160 86,158 Q100,170 114,158 C142,160 170,174 174,204 Z" fill="${shirt}"/>
      <path d="M86,158 Q100,174 114,158" fill="none" stroke="${shade(shirt, shirt === SHIRT[4] ? -.2 : .2)}" stroke-width="3"/>
      <ellipse cx="55" cy="100" rx="7.5" ry="11" fill="${skin}"/><ellipse cx="145" cy="100" rx="7.5" ry="11" fill="${skin}"/>
      <ellipse cx="56" cy="101" rx="3.5" ry="6" fill="${skinD}" opacity=".6"/><ellipse cx="144" cy="101" rx="3.5" ry="6" fill="${skinD}" opacity=".6"/>
      <path d="${HEAD[a.fs]}" fill="${skin}"/>
      <path d="M100,136 C116,136 130,128 138,116 C134,136 118,148 100,148 C82,148 66,136 62,116 C70,128 84,136 100,136 Z" fill="${skinD}" opacity=".25"/>
      ${cheeks(a.ck, skin)}
      ${facial(a.fh, hc)}
      <path d="M99,103 Q95,113 99,116 Q102,117 104,115" stroke="${shade(skin, -.28)}" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      ${mouth(a.mo)}
      ${eyes(a.ey)}
      ${brows(a.br, hc)}
      ${hFront}
      ${glasses(a.gl)}
    </g></svg>`;
}
