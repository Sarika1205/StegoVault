import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures';

const KEY = 'ledger sparrow 19';
const ID = 'ACME-07';

test.beforeEach(async ({ page, errors }) => {
  void errors;
  await page.goto('./#/mark');
});

const axe = async (page: import('@playwright/test').Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(
    r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
};

test('mark: embed, download PNG and JPEG, detect; a wrong key finds nothing', async ({
  page,
}, info) => {
  await expect(page.locator('h1')).toHaveText('Mark an image');
  await expect(page.locator('#mark-honest')).toContainText('Does not survive cropping or rotation');
  await axe(page);

  await page.getByRole('button', { name: 'Try with a sample image' }).click();
  await expect(page.locator('[data-page="mark"] .print canvas').first()).toBeVisible();
  await page.locator('#mark-key').fill(KEY);
  await page.locator('#mark-id').fill('ABCDEFGHI');
  await expect(page.getByTestId('mark-id-count')).toHaveText('9 of 8 bytes');
  await expect(page.locator('#mark-id')).toHaveAttribute('aria-invalid', 'true');
  await page.locator('#mark-id').fill(ID);
  await expect(page.getByTestId('mark-id-count')).toHaveText('7 of 8 bytes');
  await expect(page.locator('#mark-strength')).toHaveValue('1');
  await page.getByTestId('mark-btn').click();

  await expect(page.getByTestId('mark-verified')).toBeVisible();
  await expect(page.getByTestId('mark-psnr')).toContainText('dB');
  await expect(page.locator('#mark-key')).toHaveValue('');
  await expect(page.getByRole('slider', { name: 'Before and after divider' })).toBeVisible();
  await axe(page);

  const [png] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('mark-download').click(),
  ]);
  expect(png.suggestedFilename()).toBe('field-sample-marked.png');
  const [jpg] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('mark-download-jpeg').click(),
  ]);
  const jpgFile = info.outputPath('marked.jpg');
  await jpg.saveAs(jpgFile);
  expect([...readFileSync(jpgFile).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

  // Detect on the JPEG q90 copy: the mark survives lossy recompression.
  await page.getByRole('radio', { name: 'Check for a mark' }).click();
  await page.locator('#mark-check-image-file').setInputFiles(jpgFile);
  await expect(page.locator('[data-page="mark"] .print canvas').last()).toBeVisible();

  await page.locator('#mark-check-key').fill('some other key');
  await page.getByTestId('mark-check-btn').click();
  await expect(page.getByTestId('mark-outcome')).toContainText('No mark found for this key.');
  await expect(page.locator('#mark-check-key')).toHaveValue('');

  await page.locator('#mark-check-key').fill(KEY);
  await page.getByTestId('mark-check-btn').click();
  await expect(page.getByTestId('mark-found-id')).toHaveText(ID);
  await expect(page.getByTestId('mark-confidence')).toContainText('%');
  await axe(page);
});

test('how it works: the "What survives" table', async ({ page }) => {
  await page.getByRole('link', { name: 'How it works' }).click();
  const table = page.getByTestId('survives-table');
  await expect(table).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(7);
  await expect(table.getByRole('row', { name: /Rotate 1°/ })).toContainText('lost');
});
