/**
 * npm run shots [-- scene ...]
 *
 * Screenshots every demo scene at phone, tablet and desktop size into
 * design/screenshots/. Always runs in demo mode: the Supabase variables are
 * blanked for this process, whatever .env says.
 *
 * SHOTS_DIR=/some/dir writes elsewhere (for before/after comparisons).
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

process.env.VITE_SUPABASE_URL = '';
process.env.VITE_SUPABASE_ANON_KEY = '';

const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
};
const out = path.resolve(process.env.SHOTS_DIR ?? 'design/screenshots');

const server = await createServer({ server: { port: 0 }, logLevel: 'error' });
await server.listen();
const base = server.resolvedUrls.local[0];
const { SCENES } = await server.ssrLoadModule('/src/demo/scene.ts');

const asked = process.argv.slice(2);
const names = asked.length ? asked : ['home', ...SCENES];
await mkdir(out, { recursive: true });

const browser = await chromium.launch();
let failed = false;
const jobs = Object.entries(SIZES).map(async ([size, viewport]) => {
  const context = await browser.newContext({ viewport, deviceScaleFactor: size === 'phone' ? 2 : 1.5, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (e) => {
    failed = true;
    console.error(`${size}: ${e.message}`);
  });
  for (const name of names) {
    await page.goto(name === 'home' ? base : `${base}?scene=${name}`);
    await page.waitForSelector(name === 'home' ? '.home' : name === 'lobby' ? '.lobby' : '.game');
    if (name === 'stats') await page.waitForSelector('.stats-figures');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: path.join(out, `${name}-${size}.jpg`),
      type: 'jpeg',
      quality: 75,
      animations: 'disabled',
    });
  }
  await context.close();
});
await Promise.all(jobs);
await browser.close();
await server.close();
console.log(`${names.length * jobs.length} screenshots in ${path.relative(process.cwd(), out) || '.'}`);
if (failed) process.exit(1);
