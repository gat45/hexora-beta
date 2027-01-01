import { test, expect } from '@playwright/test';

test('Performances · compte les identifiants finaux et refuse une capture partielle', async ({page}) => {
  await page.goto('/');
  await page.locator('#menu-btn').click();
  await page.locator('.nav-item[data-view="performance"]').click();
  await expect(page.locator('#view-performance')).toBeVisible();
  const response = { stop:true, truncated:false, tokens:[1,2,3], tokens_predicted:3,
    timings:{predicted_ms:200, predicted_n:3} };
  const upload = () => page.locator('#hx-response').setInputFiles({
    name:'trial.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(response))
  });
  await upload();
  await expect(page.locator('#hx-rate')).toContainText('10.00 tok/s');
  response.tokens.pop();
  await upload();
  await expect(page.locator('#hx-rate')).toContainText('incomplet');
  await page.locator('#hx-trace').setInputFiles({
    name:'partial.hxt',mimeType:'text/plain',buffer:Buffer.from('HX47T1 7 160 1\nBEGIN 1 2\n')
  });
  await expect(page.locator('#hx-status')).toContainText('incomplet');
  await expect(page.locator('#hx-result')).toBeHidden();
});
