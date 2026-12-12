const { chromium } = require('/home/reed/smoke/node_modules/playwright');
(async () => {
  const b = await chromium.launch();
  for (const scheme of ['light', 'dark']) {
    const p = await b.newPage({ colorScheme: scheme, viewport: { width: scheme === 'dark' ? 400 : 1100, height: 900 } });
    p.on('pageerror', e => console.log('pageerror', e.message));
    p.on('console', m => m.type() === 'error' && console.log('console', m.text()));
    await p.goto('file://' + process.argv[2]);
    for (const k of ['overview', 'onlyboosts', 'boostmebitch', 'localbitcoiners', 'fountain', 'bullish', 'other']) {
      await p.click('#tab-' + k);
      const vis = await p.$eval('#' + k, el => !el.hidden);
      const rows = await p.$$eval(`#${k} [data-id="top"] tbody tr, #${k} [data-id="apps"] tbody tr`, r => r.length);
      const bars = await p.$$eval(`#${k} [data-id="chart"] rect`, r => r.length);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      console.log(scheme, k, 'visible', vis, 'top rows', rows, 'bars', bars, 'hscroll', wide);
      if (scheme === 'light' || k === 'boostmebitch') await p.screenshot({ path: `${process.argv[3]}-${scheme}-${k}.png`, fullPage: false });
    }
  }
  await b.close();
})();
