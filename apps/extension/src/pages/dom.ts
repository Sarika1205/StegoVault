/** Tiny DOM helpers. Text is always set via textContent; there is no innerHTML anywhere. */

type Attrs = Record<string, string | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) el.append(c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Stroke icons on a 24-unit grid, drawn for this project. */
const ICONS = {
  drop: ['M12 3v11', 'M7.5 9.5 12 14l4.5-4.5', 'M4 15v4.5h16V15'],
  lock: ['M6.5 11h11v9h-11z', 'M9 11V8a3 3 0 0 1 6 0v3', 'M12 14.5v2.5'],
  copy: ['M8.5 8.5h11v11h-11z', 'M15.5 8.5v-4h-11v11h4'],
  download: ['M12 4v10', 'M7.5 10 12 14.5 16.5 10', 'M5 19.5h14'],
  warn: ['M12 4 21 19.5H3z', 'M12 10v4.5', 'M12 16.8v.4'],
  key: ['M8 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z', 'M11.5 12H21', 'M17.5 12v3', 'M20 12v2'],
  file: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4'],
  external: ['M13.5 4.5H19.5V10.5', 'M19.5 4.5 11 13', 'M17 14v5.5H5v-12h5.5'],
  eye: [
    'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z',
    'M12 9.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6z',
  ],
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, cls = 'icon'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of ICONS[name]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
}

export function formatBytes(n: number): string {
  return n.toLocaleString(undefined);
}

/** Sanitise a suggested download name (from a hidden file or a URL). */
export function safeFileName(name: string, fallback = 'file'): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}
