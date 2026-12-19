import { expect, test } from './fixtures';

test.use({ intro: true });

test('first-run walkthrough: four steps, skippable, remembered', async ({ page, errors }) => {
  void errors;
  await page.goto('./');
  const dialog = page.getByRole('dialog', { name: 'Hide it in plain sight.' });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 3; i++) await page.getByTestId('walk-next').click();
  await expect(page.getByRole('dialog')).toContainText('Send it as a file');
  await page.getByRole('button', { name: 'Begin' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(['sv.intro.v1']);
});

test('Escape skips the walkthrough', async ({ page, errors }) => {
  void errors;
  await page.goto('./');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
