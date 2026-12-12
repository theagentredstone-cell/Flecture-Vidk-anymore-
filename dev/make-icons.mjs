// Renders app/icons/icon.svg into the PNG sizes iPhones and browsers need.
// Run: node dev/make-icons.mjs   (uses the Playwright + Chromium preinstalled
// in Claude Code cloud sessions)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const icons = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'icons');
const svg = readFileSync(path.join(icons, 'icon.svg'), 'utf8');

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: path.join(icons, name), omitBackground: false });
  console.log(`wrote ${name}`);
}
await browser.close();
