import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, fillHide, loadSample, MESSAGE, PASSWORD, tabTo, test } from './fixtures';

test.beforeEach(async ({ page, errors }) => {
  void errors;
  await page.goto('./');
});

test('ships a strict CSP and no inline scripts', async ({ page, request }) => {
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("style-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).not.toContain('unsafe');
  const html = await (await request.get('./')).text();
  const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(
    ([, attrs, body]) => !/\bsrc=/.test(attrs ?? '') || (body ?? '').trim(),
  );
  expect(inline).toEqual([]);
  expect(html).not.toMatch(/\sstyle=/);
  expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
});

test('sample image + typing updates the live readings', async ({ page }) => {
  await expect(page.locator('.col-side .readings--empty')).toBeVisible();
  await loadSample(page);
  const cap = page.locator('.col-side [data-testid="capacity-value"]');
  await expect(cap).toContainText('of 176 KB');
  await page.locator('#hide-text').fill('a');
  await expect(cap).toContainText(/^\d+ B of/);
  const before = await cap.textContent();
  await page.locator('#hide-text').fill('x'.repeat(4000) + Math.random().toString(36).repeat(200));
  await expect(cap).not.toHaveText(before ?? '');
  await expect(page.locator('.col-side [data-testid="psnr-value"]')).toContainText('dB');
  await expect(page.locator('.col-side [data-testid="risk-value"]')).toHaveText(
    /Low|Moderate|High/,
  );
});

test('hide: slider, heatmap, detectability and download', async ({ page }) => {
  await loadSample(page);
  await fillHide(page);
  await expect(page.locator('#hide-pw-strength')).toContainText('strong');
  await page.getByTestId('hide-btn').click();
  await expect(page.getByText('Sealed. The message is in the picture.')).toBeVisible();
  await expect(page.locator('#hide-pw')).toHaveValue('');
  const slider = page.getByRole('slider', { name: 'Before and after divider' });
  await expect(slider).toBeVisible();
  await page.getByTestId('heatmap-toggle').click();
  await expect(page.getByTestId('heatmap').locator('canvas')).toBeVisible();
  await expect(page.getByTestId('heatmap')).toContainText('pixels moved by one step');
  await expect(page.getByTestId('detect-table')).toBeVisible();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download').click(),
  ]);
  expect(dl.suggestedFilename()).toBe('field-sample.png');
  const bytes = readFileSync(String(await dl.path()));
  expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
});

test('reveal round trip, and the generic failure', async ({ page }, info) => {
  await loadSample(page);
  await fillHide(page);
  await page.getByTestId('hide-btn').click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download').click(),
  ]);
  const file = info.outputPath('stego.png');
  await dl.saveAs(file);

  await page.getByRole('link', { name: 'Reveal' }).click();
  await page.locator('#reveal-image-file').setInputFiles(file);
  await expect(page.locator('[data-page="reveal"] .print canvas')).toBeVisible();
  await page.locator('#reveal-pw').fill('not the right password at all');
  await page.getByTestId('reveal-btn').click();
  await expect(page.getByTestId('reveal-outcome')).toContainText(
    'Nothing found for this password.',
  );
  await expect(page.locator('#reveal-pw')).toHaveValue('');

  await page.locator('#reveal-pw').fill(PASSWORD);
  await page.getByTestId('reveal-btn').click();
  await expect(page.getByTestId('revealed-text')).toHaveText(MESSAGE);
});

test('trivially weak password blocks hiding, with a reason', async ({ page }) => {
  await loadSample(page);
  await fillHide(page, MESSAGE, 'password');
  await expect(page.locator('#hide-pw-strength')).toContainText('isn’t allowed');
  await expect(page.getByTestId('hide-btn')).toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('hide-btn').click({ force: true }); // aria-disabled, still clickable: it explains why
  await expect(page.getByText('Not ready yet. See the checklist.')).toBeVisible();
  await expect(page.locator('#hide-pw')).toBeFocused();
  await expect(page.getByText('Sealed. The message is in the picture.')).toHaveCount(0);
});

test('keyboard only: the whole hide flow without a mouse', async ({ page }) => {
  await tabTo(page, '.drop .btn--quiet');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-page="hide"] .print canvas')).toBeVisible();
  await tabTo(page, '#hide-text');
  await page.keyboard.type(MESSAGE);
  await tabTo(page, '#hide-pw');
  await page.keyboard.type(PASSWORD);
  await tabTo(page, '#hide-pw2');
  await page.keyboard.type(PASSWORD);
  await tabTo(page, '[data-testid="hide-btn"]');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Sealed. The message is in the picture.')).toBeFocused();
  await tabTo(page, '.compare-range');
  const slider = page.locator('.compare-range');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveValue('48');
  await tabTo(page, '[data-testid="download"]');
});

test('dark mode toggle', async ({ page }) => {
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await bg();
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).not.toBe(light);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('language switch to Tamil', async ({ page }) => {
  await page.getByRole('button', { name: 'தமிழ்' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
  await expect(page.locator('h1')).toHaveText('ஒரு செய்தியை மறை');
});

test('paste an image from the clipboard anywhere', async ({ page }) => {
  const b64 = readFileSync(new URL('../public/samples/field-sample.png', import.meta.url)).toString(
    'base64',
  );
  await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  }, b64);
  await expect(page.locator('[data-page="hide"] .print canvas')).toBeVisible();
  await expect(page.locator('[data-page="hide"] .print-caption')).toHaveText('pasted-image.png');
});

test('accessibility: no axe violations (WCAG 2 A/AA)', async ({ page }) => {
  const check = async () => {
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(
      r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
  };
  await check();
  await loadSample(page);
  await fillHide(page);
  await page.getByTestId('hide-btn').click();
  await expect(page.getByTestId('detect-table')).toBeVisible();
  await check();
  await page.getByTestId('theme-toggle').click();
  await check();
  await page.getByRole('link', { name: 'Reveal' }).click();
  await check();
  await page.getByRole('link', { name: 'How it works' }).click();
  await check();
});

test('works offline once loaded (service worker)', async ({ page, context }) => {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('h1')).toHaveText('Hide a message');
  await loadSample(page);
  await context.setOffline(false);
});
