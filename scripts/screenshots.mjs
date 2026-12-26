// Takes the screenshots in docs/images from a running preview of the build.
// Usage: npm run build && npx vite preview --port 4173 & node scripts/screenshots.mjs
// Set CHROMIUM_PATH to use an installed Chromium. Pages are captured at twice
// their size and saved as JPEG, so the README stays light.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const base = process.env.BASE_URL ?? 'http://localhost:4173/';
const executablePath = process.env.CHROMIUM_PATH;
mkdirSync('docs/images', { recursive: true });
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] });

async function page(width, height) {
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  return p;
}

async function sample(p, id) {
  await p.goto(`${base}#sample=${id}`);
  await p.locator('.summary-line').waitFor();
  await p.waitForTimeout(2500);
}

const desk = await page(1280, 820);
await desk.goto(base);
await desk.waitForTimeout(800);
await desk.screenshot({ type: 'jpeg', quality: 86, path: 'docs/images/start.jpg' });

await sample(desk, 'led');
await desk.locator('.part-row', { hasText: 'LED' }).first().click();
await desk.waitForTimeout(600);
await desk.screenshot({ type: 'jpeg', quality: 86, path: 'docs/images/led.jpg' });

await sample(desk, 'short');
await desk.screenshot({ type: 'jpeg', quality: 86, path: 'docs/images/short.jpg' });

await sample(desk, 'timer');
await desk.locator('.part-row', { hasText: 'Switch' }).first().click();
await desk.locator('#inspector button', { hasText: /the switch/ }).click();
await desk.waitForTimeout(3000);
await desk.locator('.panel').evaluate((el) => el.scrollTo(0, 0));
await desk.screenshot({ type: 'jpeg', quality: 86, path: 'docs/images/timer.jpg' });

const phone = await page(390, 844);
await sample(phone, 'parallel');
await phone.screenshot({ type: 'jpeg', quality: 86, path: 'docs/images/phone.jpg' });

await browser.close();
