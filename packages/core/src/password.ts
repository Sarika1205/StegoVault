/**
 * Compact, offline password strength estimator in the spirit of zxcvbn: the password is
 * covered by the cheapest sequence of patterns (dictionary words with l33t / capitals,
 * repeats, sequences, keyboard walks, years, brute force) and the total guess count is
 * mapped to a 0–4 score. Scores ≤ 1 are blocked.
 */
import { COMMON_PASSWORDS, COMMON_WORDS } from './common-passwords.js';

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  blocked: boolean;
  feedback: string;
}

const RANK = new Map<string, number>();
COMMON_PASSWORDS.forEach((w, i) => {
  if (!RANK.has(w)) RANK.set(w, i + 1);
});
const WORD_BASE = COMMON_PASSWORDS.length;
COMMON_WORDS.forEach((w, i) => {
  if (!RANK.has(w)) RANK.set(w, WORD_BASE + i * 4 + 1);
});
const MAX_WORD = Math.max(...[...RANK.keys()].map((w) => w.length));

const KEYBOARD_ROWS = [
  '`1234567890-=',
  'qwertyuiop[]\\',
  "asdfghjkl;'",
  'zxcvbnm,./',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik,9ol.0p;/',
  'qazwsxedcrfvtgbyhnujmikolp',
  'zaqxswcdevfrbgtnhymjukilop',
  '0987654321',
  'abcdefghijklmnopqrstuvwxyz',
];

const LEET: Record<string, string> = {
  '4': 'a',
  '@': 'a',
  '8': 'b',
  '3': 'e',
  '6': 'g',
  '1': 'i',
  '!': 'i',
  '|': 'i',
  '0': 'o',
  '5': 's',
  $: 's',
  '7': 't',
  '+': 't',
  '2': 'z',
  '9': 'g',
};

type Kind = 'dictionary' | 'repeat' | 'sequence' | 'keyboard' | 'year' | 'bruteforce';

interface Match {
  i: number;
  j: number; // inclusive
  guesses: number;
  kind: Kind;
}

function charsetSize(s: string): number {
  let lower = false;
  let upper = false;
  let digit = false;
  let symbol = false;
  let other = false;
  for (const ch of s) {
    if (/[a-z]/.test(ch)) lower = true;
    else if (/[A-Z]/.test(ch)) upper = true;
    else if (/[0-9]/.test(ch)) digit = true;
    else if (ch.charCodeAt(0) < 128) symbol = true;
    else other = true;
  }
  return (
    (lower ? 26 : 0) + (upper ? 26 : 0) + (digit ? 10 : 0) + (symbol ? 33 : 0) + (other ? 40 : 0)
  );
}

function capitalVariations(word: string): number {
  if (word === word.toLowerCase()) return 1;
  if (/^[A-Z][^A-Z]*$/.test(word) || /^[^A-Z]*[A-Z]$/.test(word) || word === word.toUpperCase()) {
    return 2;
  }
  let up = 0;
  let low = 0;
  for (const ch of word) {
    if (/[A-Z]/.test(ch)) up++;
    else if (/[a-z]/.test(ch)) low++;
  }
  return Math.max(2, Math.min(2 ** Math.min(up, low) * 4, 1e4));
}

function dictionaryMatches(chars: string[]): Match[] {
  const out: Match[] = [];
  const lower = chars.map((c) => c.toLowerCase());
  const unleet = lower.map((c) => LEET[c] ?? c);
  for (let i = 0; i < chars.length; i++) {
    for (let j = i + 2; j < Math.min(chars.length, i + MAX_WORD); j++) {
      const slice = chars.slice(i, j + 1).join('');
      const plain = lower.slice(i, j + 1).join('');
      const leet = unleet.slice(i, j + 1).join('');
      for (const [cand, leetUsed] of [
        [plain, false],
        [leet, leet !== plain],
      ] as const) {
        const rank = RANK.get(cand);
        if (rank === undefined) continue;
        const g = rank * capitalVariations(slice) * (leetUsed ? 4 : 1);
        out.push({ i, j, guesses: Math.max(g, 10), kind: 'dictionary' });
      }
      // reversed words
      const rev = [...plain].reverse().join('');
      const rr = RANK.get(rev);
      if (rr !== undefined && rev !== plain) {
        out.push({
          i,
          j,
          guesses: Math.max(rr * 2 * capitalVariations(slice), 10),
          kind: 'dictionary',
        });
      }
    }
  }
  return out;
}

function repeatMatches(chars: string[]): Match[] {
  const out: Match[] = [];
  const n = chars.length;
  for (let unit = 1; unit <= Math.min(16, Math.floor(n / 2)); unit++) {
    for (let i = 0; i + 2 * unit <= n; i++) {
      let j = i + unit;
      while (j < n && chars[j] === chars[j - unit]) j++;
      const len = j - i;
      if (len >= 2 * unit && (unit > 1 || len >= 3)) {
        const reps = Math.floor(len / unit);
        const end = i + reps * unit - 1;
        const base =
          unit === 1
            ? charsetSize(chars[i] ?? 'a')
            : charsetSize(chars.slice(i, i + unit).join('')) ** unit;
        out.push({ i, j: end, guesses: Math.max(base * reps, 10), kind: 'repeat' });
      }
    }
  }
  return out;
}

function walkMatches(chars: string[]): Match[] {
  const out: Match[] = [];
  const lower = chars.map((c) => c.toLowerCase());
  for (const row of KEYBOARD_ROWS) {
    for (const seq of [row, [...row].reverse().join('')]) {
      for (let i = 0; i < lower.length; i++) {
        let start = seq.indexOf(lower[i] ?? '');
        while (start >= 0) {
          let len = 1;
          while (i + len < lower.length && seq[start + len] === lower[i + len]) len++;
          if (len >= 3) {
            const kind: Kind =
              /^[0-9a-z]+$/.test(row) && (row.startsWith('abc') || row.startsWith('098'))
                ? 'sequence'
                : 'keyboard';
            out.push({ i, j: i + len - 1, guesses: Math.max(len * 50, 50), kind });
          }
          start = seq.indexOf(lower[i] ?? '', start + 1);
        }
      }
    }
  }
  // numeric ascending/descending runs like 1234, 9876, 2468
  for (let i = 0; i + 2 < chars.length; i++) {
    const a = chars[i]?.charCodeAt(0) ?? 0;
    const b = chars[i + 1]?.charCodeAt(0) ?? 0;
    const d = b - a;
    if (d === 0 || Math.abs(d) > 2) continue;
    let j = i + 1;
    while (
      j + 1 < chars.length &&
      (chars[j + 1]?.charCodeAt(0) ?? 0) - (chars[j]?.charCodeAt(0) ?? 0) === d
    )
      j++;
    if (j - i + 1 >= 3)
      out.push({ i, j, guesses: Math.max((j - i + 1) * 26, 50), kind: 'sequence' });
  }
  return out;
}

function yearMatches(pw: string): Match[] {
  const out: Match[] = [];
  const re = /(19\d\d|20\d\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pw)) !== null) {
    out.push({ i: m.index, j: m.index + 3, guesses: 120, kind: 'year' });
    re.lastIndex = m.index + 1;
  }
  return out;
}

/** Minimum guesses over all coverings (dynamic programming, zxcvbn-style). */
function estimateGuesses(pw: string): { log10: number; patterns: Set<Kind> } {
  const chars = [...pw];
  const n = chars.length;
  const card = Math.max(charsetSize(pw), 10);
  const matches = [
    ...dictionaryMatches(chars),
    ...repeatMatches(chars),
    ...walkMatches(chars),
    ...yearMatches(chars.join('')),
  ];
  // best[k] = min log10 guesses covering chars[0..k-1]; segment count penalises many pieces
  const byEnd: Match[][] = Array.from({ length: n }, () => []);
  for (const m of matches) byEnd[m.j]?.push(m);
  const best: number[] = new Array<number>(n + 1).fill(Infinity);
  const via: (Match | null)[] = new Array<Match | null>(n + 1).fill(null);
  best[0] = 0;
  const bruteChar = Math.log10(card);
  for (let k = 1; k <= n; k++) {
    // brute-force single char extension
    const prev = best[k - 1] ?? Infinity;
    if (prev + bruteChar < (best[k] ?? Infinity)) {
      best[k] = prev + bruteChar;
      via[k] = { i: k - 1, j: k - 1, guesses: card, kind: 'bruteforce' };
    }
    for (const m of byEnd[k - 1] ?? []) {
      const cost = (best[m.i] ?? Infinity) + Math.log10(m.guesses) + (m.i > 0 ? Math.log10(2) : 0);
      if (cost < (best[k] ?? Infinity)) {
        best[k] = cost;
        via[k] = m;
      }
    }
  }
  const patterns = new Set<Kind>();
  let k = n;
  while (k > 0) {
    const m = via[k];
    if (!m) break;
    patterns.add(m.kind);
    k = m.i;
  }
  return { log10: best[n] ?? 0, patterns };
}

/**
 * Score thresholds (log10 guesses). StegoVault keys are attacked offline, so they are
 * stricter than zxcvbn's online defaults: 0 < 10^4 ≤ 1 < 10^8 ≤ 2 < 10^11 ≤ 3 < 10^14 ≤ 4.
 */
export function passwordStrength(pw: string): PasswordStrength {
  if (typeof pw !== 'string' || pw.length === 0) {
    return { score: 0, blocked: true, feedback: 'Enter a password.' };
  }
  const { log10, patterns } = estimateGuesses(pw);
  const score: 0 | 1 | 2 | 3 | 4 =
    log10 < 4 ? 0 : log10 < 8 ? 1 : log10 < 11 ? 2 : log10 < 14 ? 3 : 4;
  const blocked = score <= 1;
  let feedback: string;
  if (score === 4) {
    feedback = 'Strong password.';
  } else if (score === 3) {
    feedback = 'Good. A longer passphrase would be stronger still.';
  } else if (RANK.has(pw.toLowerCase()) && (RANK.get(pw.toLowerCase()) ?? Infinity) <= WORD_BASE) {
    feedback = 'This is one of the most common passwords. Choose something nobody else uses.';
  } else if (patterns.has('repeat')) {
    feedback = 'Repeated characters like "aaa" or "abcabc" are easy to guess.';
  } else if (patterns.has('keyboard')) {
    feedback = 'Keyboard patterns like "qwerty" are among the first things attackers try.';
  } else if (patterns.has('sequence')) {
    feedback = 'Sequences like "abc" or "1234" are easy to guess.';
  } else if (patterns.has('dictionary')) {
    feedback =
      'A common word with a few digits or symbols is still easy to guess. Add more unrelated words.';
  } else if (patterns.has('year')) {
    feedback = 'Years and dates are easy to guess.';
  } else if (score <= 1) {
    feedback = 'Too short. Use a passphrase of four or more unrelated words.';
  } else {
    feedback = 'Fair. Add another word or two to make it much harder to crack.';
  }
  return { score, blocked, feedback };
}
