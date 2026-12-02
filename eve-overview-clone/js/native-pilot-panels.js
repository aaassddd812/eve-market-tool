// The flight logic still lays out its controls. This stream contains geometry,
// text and resource IDs for Trinity's 2D renderer, with no rasterized WebView.
const ROOTS = '.pl-neo, [data-win], .pl-stance, .pl-buffs, .pl-cmenu, .pl-umenu, .pl-qty, .pl-os-pop, #plTut, #plTutP, #plTutS, .pl-tcur, .pl-loading, .pl-end';
const CLIPS = new Set(['auto', 'scroll', 'hidden', 'clip']);
const q = (n) => Math.round(n * 10) / 10;

function color(css, opacity) {
  if (!css || css === 'transparent') return null;
  const rgb = css.match(/^rgba?\(([^)]+)\)$/);
  if (!rgb) return null;
  const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (p.length < 3 || !p.every(Number.isFinite)) return null;
  const a = (p[3] ?? 1) * opacity;
  return a > 0.004 ? [q(p[0] / 2.55) / 100, q(p[1] / 2.55) / 100, q(p[2] / 2.55) / 100, Math.round(a * 1000) / 1000] : null;
}

function intersection(a, b) {
  const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]);
  const right = Math.min(a[0] + a[2], b[0] + b[2]), bottom = Math.min(a[1] + a[3], b[1] + b[3]);
  return right > x && bottom > y ? [q(x), q(y), q(right - x), q(bottom - y)] : null;
}

function texturePath(img) {
  const path = new URL(img.currentSrc || img.src, location.href).pathname;
  if (!path.startsWith('/assets/eveui/')) return null;
  const local = path.slice('/assets/eveui/'.length);
  return /^[\w./-]+\.(png|dds|tga)$/i.test(local) ? `res:/ui/texture/${local}` : null;
}

export function captureNativePanels(stage, { whole = false, flightView = null } = {}) {
  const viewport = stage.getBoundingClientRect();
  const width = Math.round(viewport.width), height = Math.round(viewport.height);
  const draw = [], hit = [];
  if (!width || !height) return { width, height, draw, hit };
  const full = [0, 0, width, height];
  const rect = (r) => [q(r.left - viewport.left), q(r.top - viewport.top), q(r.width), q(r.height)];
  const ordered = whole ? [{ e: stage }] : [...stage.querySelectorAll(ROOTS)].filter((e) => !e.parentElement?.closest(ROOTS))
    .map((e) => ({ e, z: Number(getComputedStyle(e).zIndex) || 0 })).sort((a, b) => a.z - b.z);
  if (whole) {
    draw.push({ k: 'rect', r: full, c: [0.026, 0.039, 0.052, 1] });
    hit.push(full);
  } else if (flightView?.nativeDraw) draw.push(...flightView.nativeDraw(full));

  function text(value, bounds, style, opacity, clip) {
    const str = value.trim();
    const c = color(style.color, opacity);
    if (!str || !c || !bounds) return;
    const size = Number.parseFloat(style.fontSize) || 12;
    draw.push({ k: 'text', r: bounds, clip, c, text: str.slice(0, 800), size: q(size), bold: Number(style.fontWeight) >= 600 });
  }
  function visit(e, clip, inheritedOpacity) {
    if (draw.length >= 3200 || e.hidden || e.tagName === 'SCRIPT' || e.tagName === 'STYLE') return;
    const style = getComputedStyle(e);
    const opacity = inheritedOpacity * Number(style.opacity || 1);
    if (style.display === 'none' || style.visibility !== 'visible' || opacity < 0.01) return;
    if (style.display === 'contents') {
      for (const child of e.children) visit(child, clip, opacity);
      return;
    }
    const bounds = rect(e.getBoundingClientRect());
    const visible = intersection(bounds, clip);
    if (!visible) return;
    const c = color(style.backgroundColor, opacity);
    if (c) draw.push({ k: 'rect', r: visible, c });
    for (const [side, part] of [['Top', [0, 0]], ['Right', [1, 0]], ['Bottom', [0, 1]], ['Left', [0, 0]]]) {
      const n = Number.parseFloat(style[`border${side}Width`]);
      const c = n > 0 && color(style[`border${side}Color`], opacity);
      if (!c) continue;
      const [x, y, w, h] = bounds;
      const edge = ['Top', 'Bottom'].includes(side) ? [x, y + (part[1] ? h - n : 0), w, n] : [x + (part[0] ? w - n : 0), y, n, h];
      const r = intersection(edge, clip);
      if (r) draw.push({ k: 'rect', r, c });
    }
    const childClip = CLIPS.has(style.overflowX) || CLIPS.has(style.overflowY) ? visible : clip;
    if (e instanceof HTMLImageElement) {
      const uri = texturePath(e);
      if (uri) draw.push({ k: 'image', r: bounds, clip: childClip, c: [1, 1, 1, opacity], uri });
      else if (e.alt) text(e.alt, visible, style, opacity, childClip);
      return;
    }
    if (e instanceof HTMLCanvasElement && typeof e.nativeDraw === 'function') {
      for (const shape of e.nativeDraw(bounds)) draw.push({ ...shape, clip: childClip });
      return;
    }
    if (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement) {
      let value = e.value;
      if (e instanceof HTMLSelectElement) value = e.selectedOptions[0]?.textContent || '';
      if (e.type === 'checkbox' || e.type === 'radio') value = e.checked ? '●' : '○';
      if (e.type === 'password') value = '•'.repeat(value.length);
      if (e.type === 'range') {
        const fraction = Math.max(0, Math.min(1, ((Number(e.value) || 0) - (Number(e.min) || 0)) / ((Number(e.max) || 100) - (Number(e.min) || 0) || 1)));
        draw.push({ k: 'rect', r: [visible[0], visible[1] + visible[3] / 2 - 1, visible[2], 2], c: [0.23, 0.34, 0.4, 0.9] });
        draw.push({ k: 'rect', r: [visible[0] + Math.max(0, (visible[2] - 6) * fraction), visible[1], 6, visible[3]], c: [0.35, 0.7, 0.8, 1] });
        return;
      }
      text(value || e.placeholder || '', [visible[0] + 3, visible[1] + Math.max(0, (visible[3] - Number.parseFloat(style.fontSize)) / 2), visible[2], visible[3]], style, opacity, childClip);
      return;
    }
    for (const child of e.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(child);
        const bounds = rect(range.getBoundingClientRect());
        if (intersection(bounds, childClip)) text(child.textContent, bounds, style, opacity, childClip);
      } else if (child.nodeType === Node.ELEMENT_NODE) visit(child, childClip, opacity);
    }
  }

  for (const { e } of ordered) {
    const style = getComputedStyle(e), r = intersection(rect(e.getBoundingClientRect()), full);
    if (!r || e.hidden || style.display === 'none' || style.visibility !== 'visible') continue;
    if (style.pointerEvents !== 'none') hit.push(r);
    else for (const child of e.querySelectorAll('button,input,[data-pl-mode]')) {
      const b = intersection(rect(child.getBoundingClientRect()), r);
      if (b) hit.push(b);
    }
    visit(e, full, 1);
  }
  return { width, height, draw, hit };
}
