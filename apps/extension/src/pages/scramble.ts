/**
 * Reveal effect: the text resolves left to right out of random glyphs, like a terminal
 * decrypting it. Skipped entirely for prefers-reduced-motion and for long texts. Whitespace
 * is never scrambled so the layout does not jump. `busy` (the live region) is aria-busy while
 * the effect runs, so screen readers announce only the final text.
 */
const GLYPHS = '!<>-_\\/[]{}=+*^?#01ABCDEFabcdef';
const DURATION_MS = 700;
const MAX_CHARS = 1500;

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function scrambleFrame(text: string, progress: number, rand: () => number): string {
  const solved = Math.floor(text.length * progress);
  let out = text.slice(0, solved);
  for (let i = solved; i < text.length; i++) {
    const ch = text.charAt(i);
    out += /\s/.test(ch) ? ch : GLYPHS[Math.floor(rand() * GLYPHS.length)];
  }
  return out;
}

export function scrambleInto(el: HTMLElement, text: string, busy: HTMLElement): void {
  if (
    prefersReducedMotion() ||
    text.length > MAX_CHARS ||
    typeof requestAnimationFrame !== 'function'
  ) {
    el.textContent = text;
    return;
  }
  busy.setAttribute('aria-busy', 'true');
  const start = performance.now();
  const step = (now: number): void => {
    if (!el.isConnected) return;
    const p = Math.min(1, (now - start) / DURATION_MS);
    el.textContent = p >= 1 ? text : scrambleFrame(text, p, Math.random);
    if (p < 1) requestAnimationFrame(step);
    else busy.setAttribute('aria-busy', 'false');
  };
  el.textContent = scrambleFrame(text, 0, Math.random);
  requestAnimationFrame(step);
}
