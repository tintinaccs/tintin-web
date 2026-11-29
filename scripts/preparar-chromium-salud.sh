#!/usr/bin/env bash
set -euo pipefail

node node_modules/playwright/cli.js install chromium

verify_chromium() {
  node --input-type=module <<'JS'
import { chromium } from 'playwright';
const browser = await chromium.launch({ timeout: 15000 });
try {
  const page = await browser.newPage();
  await page.setContent('<title>Chromium</title>');
  if (await page.title() !== 'Chromium') throw new Error('Chromium no pudo leer la página de prueba.');
} finally {
  await browser.close();
}
JS
}

if ! verify_chromium; then
  echo 'Chromium no inició con las bibliotecas del runner. Instalando las dependencias de Playwright.'
  bash scripts/preparar-red-apt-ci.sh
  node node_modules/playwright/cli.js install-deps chromium
  verify_chromium
fi
