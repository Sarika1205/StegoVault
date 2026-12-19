import { expect, fillHide, loadSample, test } from './fixtures';

test('mobile: readings sit inline and the hide flow works', async ({ page, errors }) => {
  void errors;
  await page.goto('./');
  await expect(page.locator('.col-side')).toBeHidden();
  await loadSample(page);
  await fillHide(page);
  await expect(page.locator('.readings-inline [data-testid="psnr-value"]')).toContainText('dB');
  await page.getByTestId('hide-btn').click();
  await expect(page.getByTestId('compare')).toBeVisible();
  const box = await page.getByTestId('compare').boundingBox();
  const vw = page.viewportSize()?.width ?? 0;
  expect(box?.width ?? Infinity).toBeLessThanOrEqual(vw);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);
});
