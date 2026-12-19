import { useEffect, useRef, useState } from 'preact/hooks';

const GLYPHS = '!<>-_/[]{}=+*^?#01ABCDEFabcdef$%&';
const MAX_ANIMATED = 1500;
const DURATION = 900;

/**
 * The revealed message, "decrypted" in place: every character starts as
 * noise and settles left to right. The real text is in the DOM from the first
 * frame (screen readers and copy get it at once); the noise is an aria-hidden
 * overlay. Skipped under prefers-reduced-motion and for long messages.
 */
export function Scramble({ text, testId }: { text: string; testId?: string }) {
  const [playing, setPlaying] = useState(
    () =>
      text.length <= MAX_ANIMATED &&
      !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches),
  );
  const overlay = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!playing) return;
    const chars = [...text];
    const n = chars.length || 1;
    const settle = chars.map((_, i) => (i / n) * DURATION * 0.75 + Math.random() * DURATION * 0.25);
    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const el = overlay.current;
      const dt = now - start;
      if (!el || dt >= DURATION) {
        setPlaying(false);
        return;
      }
      let out = '';
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i] ?? '';
        out +=
          dt >= (settle[i] ?? 0) || /\s/.test(c) ? c : GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }
      el.textContent = out;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, text]);

  return (
    <div class={`scramble${playing ? ' is-playing' : ''}`}>
      <pre class="slip-text scramble-text" data-testid={testId}>
        {text}
      </pre>
      {playing && <pre class="slip-text scramble-noise" aria-hidden="true" ref={overlay} />}
    </div>
  );
}
