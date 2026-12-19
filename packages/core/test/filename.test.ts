import { describe, expect, it } from 'vitest';
import { safeFileName } from '../src/filename.js';

describe('safeFileName', () => {
  it('reduces names to one safe component', () => {
    expect(safeFileName('report.pdf')).toBe('report.pdf');
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Windows\\system32\\evil.dll')).toBe('evil.dll');
    expect(safeFileName('..')).toBe('file');
    expect(safeFileName('')).toBe('file');
    expect(safeFileName('   ')).toBe('file');
    expect(safeFileName('.bashrc')).toBe('bashrc');
    expect(safeFileName('name. . ')).toBe('name');
    expect(safeFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(safeFileName('a\u0000b\nc\u0085d.txt')).toBe('abcd.txt');
    expect(safeFileName('CON')).toBe('_CON');
    expect(safeFileName('com1.txt')).toBe('_com1.txt');
    expect(safeFileName('lpt9')).toBe('_lpt9');
    expect(safeFileName('console.txt')).toBe('console.txt');
    expect(safeFileName('a<b>c:d"e|f?g*h')).toBe('a_b_c_d_e_f_g_h');
    expect(safeFileName('கோப்பு.txt')).toBe('கோப்பு.txt');
  });

  it('truncates to 255 UTF-8 bytes keeping the extension', () => {
    const n = safeFileName('ப'.repeat(200) + '.png');
    expect(new TextEncoder().encode(n).length).toBeLessThanOrEqual(255);
    expect(n.endsWith('.png')).toBe(true);
  });
});
