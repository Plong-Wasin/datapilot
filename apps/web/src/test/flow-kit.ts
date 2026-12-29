// What the browser flows share: screenshots in both languages at phone and desktop size, and the
// checks made on each one (no horizontal scroll, no target under 44px).
import type { BrowserContext, Page } from 'playwright-core';
import { en } from '../i18n/en';
import { th } from '../i18n/th';

export const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };

/** The account block stays on screen, however long the navigation is. */
export async function signOutInView(page: Page) {
  await page.setViewportSize(SIZES.desktop);
  const button = page.locator('aside').getByRole('button', { name: en.auth.signOut });
  const box = await button.boundingBox();
  if (!box || box.y < 0 || box.y + box.height > SIZES.desktop.height) {
    throw new Error(`Flow failed: Sign out is outside 1280x800: ${JSON.stringify(box)}`);
  }
}

export function flowKit(shots: string) {
  const problems: string[] = [];
  let count = 0;

  async function inspect(page: Page, name: string) {
    const found = await page.evaluate(() => {
      const out: string[] = [];
      const doc = document.documentElement;
      if (doc.scrollWidth > doc.clientWidth) {
        out.push(`horizontal scroll ${doc.scrollWidth} > ${doc.clientWidth}`);
      }
      for (const el of document.querySelectorAll('a[href], button, input, select, textarea')) {
        const box = el.getBoundingClientRect();
        // Hidden, or the skip link until it has focus.
        if (box.width <= 1 || box.height <= 1 || el.closest('[aria-hidden="true"]')) continue;
        if (box.height < 43.5 || box.width < 43.5) {
          out.push(
            `target ${Math.round(box.width)}x${Math.round(box.height)}: ${el.outerHTML.slice(0, 90)}`,
          );
        }
      }
      return out;
    });
    problems.push(...found.map((problem) => `${name}: ${problem}`));
  }

  async function switchLanguage(page: Page, language: 'th' | 'en') {
    const current = await page.evaluate(() => document.documentElement.lang);
    if (current === language) return;
    const messages = current === 'th' ? th : en;
    const select = page.getByLabel(messages.preferences.language, { exact: true });
    if (await select.isVisible()) await select.selectOption(language);
    else {
      await page.evaluate((value) => localStorage.setItem('datapilot.language', value), language);
      await page.reload();
      await page.waitForLoadState('networkidle');
    }
  }

  /** Ends in English at desktop size, where the flow carries on. */
  async function shoot(page: Page, name: string) {
    for (const language of ['th', 'en'] as const) {
      await page.setViewportSize(SIZES.desktop);
      await switchLanguage(page, language);
      for (const [size, viewport] of Object.entries(SIZES)) {
        await page.setViewportSize(viewport);
        // A sticky header is drawn where the page is scrolled to.
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: `${shots}/${name}.${language}.${size}.png`,
          fullPage: true,
          animations: 'disabled',
        });
        count += 1;
        await inspect(page, `${name}.${language}.${size}`);
      }
    }
    await page.setViewportSize(SIZES.desktop);
  }

  async function person(context: BrowserContext) {
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    return page;
  }

  return { problems, inspect, switchLanguage, shoot, person, taken: () => count };
}
