import { test, expect } from '@playwright/test';

test.describe('Chat', () => {
  test('envoi d\'un message et réception d\'une réponse', async ({ page }) => {
    await page.goto('/');
    const input = page.locator('#input');
    await input.fill('Bonjour Hexora');
    await page.locator('#send-btn').click();

    // Le message utilisateur apparaît
    await expect(page.locator('.msg.user')).toContainText('Bonjour Hexora');

    // Une réponse assistant arrive (fake completeImpl)
    await expect(page.locator('.msg.assistant')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.msg.assistant .md')).toContainText('Réponse E2E');
  });

  test('bouton mode cycle LOCAL / INTERNET / AUTO', async ({ page }) => {
    await page.goto('/');
    const modeBtn = page.locator('#mode-btn');
    await expect(modeBtn).toContainText('LOCAL');
    await modeBtn.click();
    await expect(modeBtn).toContainText('INTERNET');
    await modeBtn.click();
    await expect(modeBtn).toContainText('AUTO');
  });

  test('chips rapides envoient un message', async ({ page }) => {
    await page.goto('/');
    await page.locator('#more-btn').click();
    await page.locator('.chip[data-quick="settings"]').click();
    await expect(page.locator('.msg.user')).toBeVisible({ timeout: 10_000 });
  });
});
