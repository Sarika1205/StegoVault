import { test as base, expect, type Page } from '@playwright/test';

export const PASSWORD = 'copper lantern orchard midnight';
export const MESSAGE = 'Meet at the north gate, Thursday 06:40.';

/** Every test: intro dismissed (unless opted in), console errors collected and asserted empty. */
export const test = base.extend<{ intro: boolean; errors: string[] }>({
  intro: [false, { option: true }],
  errors: async ({ page, intro }, use) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    if (!intro) await page.addInitScript(() => localStorage.setItem('sv.intro.v1', 'done'));
    await use(errors);
    expect(errors, 'console errors').toEqual([]);
  },
});
export { expect };

export async function loadSample(page: Page) {
  await page.getByRole('button', { name: 'Try with a sample image' }).click();
  await expect(page.locator('[data-page="hide"] .print canvas')).toBeVisible();
}

export async function fillHide(page: Page, msg = MESSAGE, pw = PASSWORD) {
  await page.locator('#hide-text').fill(msg);
  await page.locator('#hide-pw').fill(pw);
  await page.locator('#hide-pw2').fill(pw);
}

/** Press Tab until `selector` has focus (keyboard-only navigation). */
export async function tabTo(page: Page, selector: string, max = 60) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
  }
  throw new Error(`could not reach ${selector} with Tab`);
}
