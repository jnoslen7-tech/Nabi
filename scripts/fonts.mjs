/**
 * node scripts/fonts.mjs
 *
 * Refreshes the self-hosted fonts in public/fonts/ from Google Fonts. Run it
 * after adding a kanji to the UI: the mincho holds only the characters in KANJI.
 * All three families are under the SIL Open Font License (public/fonts/OFL.txt).
 */
import { mkdir, writeFile } from 'node:fs/promises';

export const KANJI = '花火赤黄緑青白虹';

const FONTS = [
  { file: 'eb-garamond-600', family: 'EB Garamond:wght@600' },
  { file: 'eb-garamond-500-italic', family: 'EB Garamond:ital,wght@1,500' },
  { file: 'barlow-semi-condensed-500', family: 'Barlow Semi Condensed:wght@500' },
  { file: 'barlow-semi-condensed-600', family: 'Barlow Semi Condensed:wght@600' },
  { file: 'shippori-mincho-700', family: 'Shippori Mincho:wght@700', text: KANJI },
];
// Google serves woff2 only to browsers it knows.
const headers = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

await mkdir('public/fonts', { recursive: true });
for (const { file, family, text } of FONTS) {
  const query = new URLSearchParams({ family, ...(text ? { text } : {}) });
  const css = await (await fetch(`https://fonts.googleapis.com/css2?${query}`, { headers })).text();
  // Without `text`, there is one block per script; keep basic Latin.
  const block = text ? css : css.slice(css.indexOf('/* latin */'));
  const url = /url\((https:[^)]+)\) format\('woff2'\)/.exec(block)?.[1];
  if (!url) throw new Error(`No woff2 for ${family}`);
  const data = Buffer.from(await (await fetch(url)).arrayBuffer());
  await writeFile(`public/fonts/${file}.woff2`, data);
  console.log(`${file}.woff2  ${(data.length / 1024).toFixed(1)} KB`);
}
