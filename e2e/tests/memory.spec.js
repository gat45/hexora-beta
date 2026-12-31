import { test, expect } from '@playwright/test';

test.describe('Mémoire', () => {
  test('ajouter et afficher un souvenir', async ({ page }) => {
    await page.goto('/');
    await page.locator('#menu-btn').click();
    await page.locator('.nav-item[data-view="memory"]').click();

    const input = page.locator('#memory-input');
    await input.fill('Je préfère les réponses courtes');
    await page.locator('#memory-form button[type="submit"]').click();

    await expect(page.locator('#memory-list .card')).toContainText('réponses courtes');
  });
});
