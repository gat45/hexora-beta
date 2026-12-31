import { test, expect } from '@playwright/test';

test.describe('Navigation', () => {
  test('page d\'accueil charge et affiche le chat', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Hexora/);
    await expect(page.locator('#view-chat')).toBeVisible();
    await expect(page.locator('#input')).toBeVisible();
    await expect(page.locator('#send-btn')).toBeVisible();
  });

  test('menu latéral ouvre et navigue vers les vues', async ({ page }) => {
    await page.goto('/');
    await page.locator('#menu-btn').click();
    await expect(page.locator('#drawer')).toHaveClass(/open/);

    // Naviguer vers Outils
    await page.locator('.nav-item[data-view="tools"]').click();
    await expect(page.locator('#view-tools')).toBeVisible();
    await expect(page.locator('#view-title')).toHaveText('Outils');

    // Naviguer vers Mémoire
    await page.locator('#menu-btn').click();
    await page.locator('.nav-item[data-view="memory"]').click();
    await expect(page.locator('#view-memory')).toBeVisible();
  });

  test('pill moteur ouvre la vue engines', async ({ page }) => {
    await page.goto('/');
    await page.locator('#engine-pill').click();
    await expect(page.locator('#view-engines')).toBeVisible();
  });
});
