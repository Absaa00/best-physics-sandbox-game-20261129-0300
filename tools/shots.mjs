// TumbleYard screenshot driver: loads game/index.html?shot=N in headless
// Chromium, waits for the game to finish its fixed-step scene, then saves a
// 1280x480 JPEG. The renders come from the game's own code — no mocks.
// Run: node tools/shots.mjs  (writes screenshots/1-motion.jpg ... 4-build.jpg)
import { chromium } from '/home/hatch/workspace/makefun/playwright-core/index.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GAME = join(ROOT, 'game', 'index.html');
const OUT = join(ROOT, 'screenshots');
mkdirSync(OUT, { recursive: true });

const SHOTS = [
  { n: 1, file: '1-motion.jpg' },
  { n: 2, file: '2-collapse.jpg' },
  { n: 3, file: '3-toolbar.jpg' },
  { n: 4, file: '4-build.jpg' }
];

const browser = await chromium.launch({ args: ['--no-sandbox'] });
for (const shot of SHOTS) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 480 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const url = pathToFileURL(GAME).href + '?shot=' + shot.n;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__shotReady === true, null, { timeout: 30000 });
  await page.waitForTimeout(150);
  const buf = await page.screenshot({ type: 'jpeg', quality: 82 });
  writeFileSync(join(OUT, shot.file), buf);
  console.log(shot.file + ': ' + buf.length + ' bytes' + (errors.length ? ' ERRORS: ' + errors.join(' | ') : ''));
  await page.close();
}
await browser.close();
console.log('done');
