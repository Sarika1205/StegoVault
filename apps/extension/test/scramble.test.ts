import { describe, expect, it } from 'vitest';
import { scrambleFrame } from '../src/pages/scramble';

describe('reveal scramble', () => {
  const text = 'meet at 9\nbring the key';
  it('keeps length and whitespace, and resolves fully at the end', () => {
    const f = scrambleFrame(text, 0.3, () => 0.5);
    expect(f).toHaveLength(text.length);
    for (let i = 0; i < text.length; i++)
      if (/\s/.test(text.charAt(i))) expect(f.charAt(i)).toBe(text.charAt(i));
    expect(f.startsWith(text.slice(0, Math.floor(text.length * 0.3)))).toBe(true);
    expect(scrambleFrame(text, 1, Math.random)).toBe(text);
  });
});
