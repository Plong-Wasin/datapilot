// Screenshots of every answer component and state, in both languages and themes at phone and
// desktop size, failing on a horizontal scroll or a target under 44px.
// Run from `apps/web`: `bun src/features/answer/shots.flow.ts`.
import { mkdirSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const web = new URL('../../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${web}../../.local/screenshots/13-answer-components`;
const SIZES = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } };
const STATES = [
  'components',
  'mixed-signs',
  'labelled',
  'empty',
  'one-row-truncated',
  'unavailable',
  'fallback',
  'streaming',
];

mkdirSync(shots, { recursive: true });
const server = await createServer({
  configFile: false,
  root: `${web}src/features/answer/shots`,
  resolve: { alias: { '@': `${web}src` } },
  plugins: [tailwindcss(), react()],
  server: { host: '127.0.0.1', port: 0, fs: { allow: [`${web}../..`] } },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch();
const problems: string[] = [];
let count = 0;
try {
  const page = await browser.newPage({ hasTouch: true });
  page.on('pageerror', (error) => problems.push(error.message));
  for (const state of STATES) {
    for (const language of ['th', 'en']) {
      for (const theme of ['light', 'dark']) {
        for (const [size, viewport] of Object.entries(SIZES)) {
          const name = `${state}.${language}.${theme}.${size}`;
          await page.setViewportSize(viewport);
          await page.goto(
            `${server.resolvedUrls?.local[0]}?state=${state}&language=${language}&theme=${theme}`,
          );
          await page.waitForLoadState('networkidle');
          await page.locator('main > div > *').first().waitFor();
          await page.screenshot({
            path: `${shots}/${name}.png`,
            fullPage: true,
            animations: 'disabled',
          });
          count += 1;
          if (state === 'labelled') {
            await page.locator('figure summary').first().click();
            await page.screenshot({ path: `${shots}/as-table.${name}.png`, fullPage: true });
            count += 1;
          }
          // A point picked: by keyboard on the desktop, by a finger on the phone.
          if (state === 'mixed-signs') {
            const plot = page.getByRole('slider').first();
            if (size === 'phone') {
              await plot.tap();
            } else {
              await plot.focus();
              await page.keyboard.press('ArrowRight');
            }
            await page
              .locator('figure:has([role="slider"])')
              .first()
              .screenshot({ path: `${shots}/point.${name}.png` });
            count += 1;
          }
          const found = await page.evaluate(() => {
            const out: string[] = [];
            const doc = document.documentElement;
            if (doc.scrollWidth > doc.clientWidth) {
              out.push(`horizontal scroll ${doc.scrollWidth} > ${doc.clientWidth}`);
            }
            for (const el of document.querySelectorAll('button, summary')) {
              const box = el.getBoundingClientRect();
              if (box.width > 1 && (box.height < 43.5 || box.width < 43.5)) {
                out.push(`target ${Math.round(box.width)}x${Math.round(box.height)}`);
              }
            }
            return out;
          });
          problems.push(...found.map((problem) => `${name}: ${problem}`));
        }
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (problems.length) throw new Error(problems.join('\n'));
console.log(`${count} screenshots in ${shots}`);
