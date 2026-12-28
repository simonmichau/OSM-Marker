// Composes a shareable picture: title, the map as currently framed, a legend of the highlights, and the
// attribution OpenStreetMap's licence requires. Everything is drawn on a canvas in device pixels.

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const ATTRIBUTION = 'Map data © OpenStreetMap contributors · © OpenMapTiles · Tiles by OpenFreeMap · MapLibre';
const MAX_LEGEND = 40;

/** Wrap text to a pixel width (ctx font must be set); long words are broken; ends with "…" when cut. */
function wrap(ctx, text, maxW, maxLines) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (ctx.measureText(word).width > maxW) {
        let i = word.length;
        while (i > 1 && ctx.measureText(word.slice(0, i)).width > maxW) i--;
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, i));
        word = word.slice(i);
      }
      const t = line ? line + ' ' + word : word;
      if (line && ctx.measureText(t).width > maxW) { lines.push(line); line = word; } else line = t;
    }
    lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const cut = lines.slice(0, maxLines);
  let last = cut[maxLines - 1];
  while (last.length > 1 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
  cut[maxLines - 1] = last + '…';
  return cut;
}

function swatch(ctx, it, x, y, s) {
  const r = 7 * s, cx = x + r, cy = y + r;
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = it.color;
  ctx.lineWidth = 3 * s;
  ctx.lineCap = 'round';
  if (it.kind === 'line') {
    ctx.globalAlpha = it.opacity;
    ctx.beginPath(); ctx.moveTo(x, cy + r * 0.6); ctx.lineTo(x + 2 * r, cy - r * 0.6); ctx.stroke();
  } else if (it.kind === 'area') {
    ctx.globalAlpha = Math.min(1, it.opacity * 0.45);
    ctx.fillRect(x, y, 2 * r, 2 * r);
    ctx.globalAlpha = it.opacity;
    ctx.strokeRect(x + 1.5 * s, y + 1.5 * s, 2 * r - 3 * s, 2 * r - 3 * s);
  } else {
    ctx.globalAlpha = it.opacity;
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.75, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2 * s; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  ctx.restore();
}

/**
 * @param {{map: HTMLCanvasElement, scale: number, title: string, items: Array<{name:string,note?:string,color:string,opacity:number,kind:'point'|'line'|'area'}>,
 *          legend: boolean, date: string}} o  `scale` = device pixels per CSS pixel of the captured map.
 */
export function composeImage({ map, scale: s, title, items, legend, date }) {
  const W = map.width, pad = 16 * s;
  const m = document.createElement('canvas').getContext('2d');

  const header = title ? 52 * s : 0;
  const shown = items.slice(0, MAX_LEGEND), more = items.length - shown.length;
  const cols = Math.max(1, Math.min(3, Math.floor(W / (280 * s))));
  const gap = 18 * s, colW = (W - pad * 2 - gap * (cols - 1)) / cols, textW = colW - 26 * s;

  const entries = shown.map(it => {
    m.font = `${12 * s}px ${FONT}`;
    const note = it.note ? wrap(m, it.note, textW, 4) : [];
    return { it, note, h: 19 * s + note.length * 15 * s + 9 * s };
  });
  const rows = [];
  for (let i = 0; i < entries.length; i += cols) {
    const row = entries.slice(i, i + cols);
    rows.push({ row, h: Math.max(...row.map(e => e.h)) });
  }
  const legendH = legend && entries.length ? pad + rows.reduce((a, r) => a + r.h, 0) + (more > 0 ? 18 * s : 0) + pad * 0.4 : 0;
  const footer = 30 * s;

  const c = document.createElement('canvas');
  c.width = W; c.height = Math.ceil(header + map.height + legendH + footer);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.textBaseline = 'alphabetic';

  if (title) {
    ctx.fillStyle = '#1c1c1e'; ctx.font = `700 ${24 * s}px ${FONT}`;
    let t = title;
    while (t.length > 1 && ctx.measureText(t).width > W - pad * 2) t = t.slice(0, -1);
    ctx.fillText(t === title ? t : t + '…', pad, header * 0.68);
  }
  ctx.drawImage(map, 0, header);
  ctx.strokeStyle = '#d0d0d4'; ctx.lineWidth = s; ctx.strokeRect(0, header, W, map.height);

  let y = header + map.height + pad;
  if (legendH) {
    for (const { row, h } of rows) {
      row.forEach(({ it, note }, i) => {
        const x = pad + i * (colW + gap);
        swatch(ctx, it, x, y + 2 * s, s);
        ctx.fillStyle = '#1c1c1e'; ctx.font = `600 ${13 * s}px ${FONT}`;
        let n = it.name;
        while (n.length > 1 && ctx.measureText(n).width > textW) n = n.slice(0, -1);
        ctx.fillText(n === it.name ? n : n + '…', x + 26 * s, y + 14 * s);
        ctx.fillStyle = '#555'; ctx.font = `${12 * s}px ${FONT}`;
        note.forEach((ln, k) => ctx.fillText(ln, x + 26 * s, y + 31 * s + k * 15 * s));
      });
      y += h;
    }
    if (more > 0) { ctx.fillStyle = '#777'; ctx.font = `italic ${12 * s}px ${FONT}`; ctx.fillText(`+ ${more} more not shown`, pad, y + 12 * s); }
  }

  ctx.fillStyle = '#888'; ctx.font = `${11 * s}px ${FONT}`;
  const fy = c.height - 11 * s;
  ctx.fillText(ATTRIBUTION, pad, fy);
  ctx.textAlign = 'right'; ctx.fillText(date, W - pad, fy);
  return c;
}
