import fs from 'fs';
import path from 'path';

const MOBILE_ROOT = path.join(__dirname, '../..');

/** Text fields that store a plain decimal. They are not a printed price. */
const PLAIN_DECIMAL_INPUTS = [
  'src/components/catalog/item-form-sheet.tsx',
  'src/components/quotes/line-item-row.tsx',
  'src/components/rate-card/edit-price-sheet.tsx',
  'src/quotes/material-markup.ts',
];

const SKIP_DIRS = new Set(['node_modules', 'android', 'ios', 'dist', 'coverage', '.expo']);

function filesWithToFixed(dir: string, found: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      filesWithToFixed(full, found);
      continue;
    }
    if (!/\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
    if (/\.test\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (text.includes('.toFixed(')) {
      found.push(path.relative(MOBILE_ROOT, full));
    }
  }
}

describe('printed money formatting', () => {
  it('keeps toFixed off printed prices and only in plain decimal inputs', () => {
    const found: string[] = [];
    filesWithToFixed(MOBILE_ROOT, found);
    expect(found.sort()).toEqual([...PLAIN_DECIMAL_INPUTS].sort());

    for (const rel of PLAIN_DECIMAL_INPUTS) {
      const lines = fs.readFileSync(path.join(MOBILE_ROOT, rel), 'utf8').split('\n');
      const moneyLines = lines.filter((line) => line.includes('.toFixed('));
      expect(moneyLines.length).toBeGreaterThan(0);
      for (const line of moneyLines) {
        expect(line).toContain('.toFixed(2)');
        expect(line).not.toMatch(/[$₪]/);
        expect(line).not.toContain('currencySymbol');
      }
    }
  });
});
