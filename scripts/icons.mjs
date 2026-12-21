/**
 * node scripts/icons.mjs
 *
 * Exports design/icon/*.svg (the 花火 seal; the kanji are outlines from
 * Shippori Mincho ExtraBold) to the PNG sizes the app uses.
 */
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const OUT = [
  { svg: 'icon', png: 'icon-192', size: 192 },
  { svg: 'icon', png: 'icon-512', size: 512 },
  // iOS rounds the corners itself, so it gets a full square.
  { svg: 'icon-square', png: 'apple-touch-icon', size: 180 },
  // Android may crop to a circle: everything sits inside the central 80%.
  { svg: 'icon-maskable', png: 'icon-maskable-512', size: 512 },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const { svg, png, size } of OUT) {
  const source = await readFile(`design/icon/${svg}.svg`, 'utf8');
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw}</style>${source}`);
  await page.screenshot({ path: `public/icons/${png}.png`, omitBackground: true });
}
await browser.close();
