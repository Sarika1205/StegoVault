import { describe, expect, it } from 'vitest';
import { passwordStrength } from '../src/password.js';

describe('passwordStrength', () => {
  it('blocks trivially weak passwords', () => {
    for (const pw of [
      '',
      'a',
      'password',
      'Password1',
      'P@ssw0rd',
      'qwerty123',
      'aaaaaaaaaaaa',
      'abcabcabcabc',
      '1234567890',
      'asdfghjkl',
      'monkey2024',
      'Dragon!',
      'iloveyou',
      'zxcvbnm,./',
      'summer2024!',
      'qazwsxedc',
      'a'.repeat(1000),
      '12345678',
      'letmein1',
    ]) {
      const s = passwordStrength(pw);
      expect(s.blocked, pw).toBe(true);
      expect(s.score, pw).toBeLessThanOrEqual(1);
      expect(s.feedback.length).toBeGreaterThan(0);
    }
  });

  it('accepts long passphrases and random strings', () => {
    for (const pw of [
      'correct horse battery staple',
      'violet-anchor-47-harbour',
      'Xk9#mQ2$vL7p',
      'நீலவானம் கடல் 47 மலை',
    ]) {
      const s = passwordStrength(pw);
      expect(s.blocked, pw).toBe(false);
      expect(s.score, pw).toBeGreaterThanOrEqual(3);
    }
  });

  it('gives pattern-specific feedback', () => {
    expect(passwordStrength('password').feedback).toMatch(/most common/);
    expect(passwordStrength('zzzzzzzzz').feedback).toMatch(/Repeated/);
    expect(passwordStrength('qwertyuiop[').feedback).toMatch(/Keyboard/);
  });

  it('is monotone-ish: adding random words raises the score', () => {
    const a = passwordStrength('harbour').score;
    const b = passwordStrength('harbour violet').score;
    const c = passwordStrength('harbour violet anchor pebble').score;
    expect(b).toBeGreaterThanOrEqual(a);
    expect(c).toBeGreaterThanOrEqual(b);
  });

  it('is fast on 1024-character input', () => {
    const t = performance.now();
    passwordStrength('ab1!'.repeat(256));
    passwordStrength('x'.repeat(1024));
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
