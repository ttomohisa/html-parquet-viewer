// Browser-level checks against the shipped single HTML. No app mocks are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test, before, after } = require('node:test');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const htmlFile = path.join(root, 'parquet-viewer.html');
const sampleFile = path.join(root, 'assets', 'sample_snappy.parquet');
const appHtml = fs.readFileSync(htmlFile);
const candidates = [
  process.env.BROWSER_EXECUTABLE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome'
].filter(Boolean);
const executablePath = candidates.find(p => fs.existsSync(p));
assert.ok(executablePath, 'a browser binary is required for the browser E2E checks');

let browser, server, localUrl;
before(async () => {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/parquet-viewer.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(appHtml);
    } else {
      res.writeHead(404); res.end('Not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  localUrl = 'http://127.0.0.1:' + server.address().port + '/';
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function openPage({ locale = 'en-US', width = 1280, url = null } = {}) {
  const context = await browser.newContext({
    locale, viewport: { width, height: 840 }, acceptDownloads: true
  });
  const page = await context.newPage();
  const errors = [], unexpectedRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (!request.url().startsWith(localUrl) && !request.url().startsWith('file:') && !request.url().startsWith('data:')) {
      unexpectedRequests.push(request.url());
    }
  });
  try {
    await page.goto(url || localUrl, { waitUntil: 'load' });
    await page.locator('#language').waitFor({ state: 'visible' });
  } catch (err) {
    await context.close();
    throw err;
  }
  return { context, page, errors, unexpectedRequests,
    async close() { await context.close(); } };
}
async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#status')?.classList.contains('ok')
    && document.querySelector('#data-head th[data-column]'), { timeout: 60000 });
}
async function loadSample(page) {
  await page.locator('#file').setInputFiles(sampleFile);
  await ready(page);
  assert.ok(await page.locator('#data-head th[data-column]').count() > 0);
  assert.ok(await page.locator('#data-body tr').count() > 0);
}
async function downloadCsv(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.locator('#download-csv').click()
  ]);
  const downloadedFile = await download.path();
  assert.ok(downloadedFile);
  return { filename: download.suggestedFilename(), value: fs.readFileSync(downloadedFile, 'utf8') };
}
async function captureOnFailure(page, err, label) {
  try {
    const folder = path.join(root, 'test-results');
    fs.mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: path.join(folder, label + '.png'), fullPage: true });
  } catch {}
  throw err;
}

test('offline About shows the copy data in both languages', { timeout: 45000 }, async () => {
  const h = await openPage({ url: pathToFileURL(htmlFile).href, locale: 'ja-JP', width: 320 });
  try {
    const { page } = h;
    const about = page.locator('[data-bk-about]');
    for (const language of ['ja', 'en']) {
      if (language === 'en') await page.locator('#language').click();
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      await page.locator('[data-bk-action="help"]:visible').click();
      await about.locator(':scope > summary').click();
      const info = await about.locator('[data-bk-info]').evaluate(el => ({ ...el.dataset }));
      assert.match(info.built, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
      const shown = await about.innerText();
      assert.ok(shown.includes(info.version) && shown.includes(info.built), language);
      await page.keyboard.press('Escape');
      await about.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unexpectedRequests, []);
  } finally { await h.close(); }
});

test('Japanese/English selection persists and narrow viewports stay usable', { timeout: 90000 }, async () => {
  const h = await openPage({ locale: 'ja-JP', width: 320 });
  try {
    const page = h.page;
    assert.equal(await page.locator('html').getAttribute('lang'), 'ja');
    assert.equal(await page.locator('#language').innerText(), 'EN');
    for (const width of [320, 360, 390, 600, 1280]) {
      await page.setViewportSize({ width, height: 840 });
      const sizes = await page.evaluate(() => {
        const title = document.querySelector('.header-top .title').getBoundingClientRect();
        const button = document.querySelector('#language').getBoundingClientRect();
        return {
          body: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
          titleEnd: title.right, buttonStart: button.left,
          buttonWidth: button.width, buttonHeight: button.height
        };
      });
      assert.ok(sizes.body <= sizes.viewport + 1, 'horizontal overflow at ' + width + ': ' + JSON.stringify(sizes));
      assert.ok(sizes.titleEnd <= sizes.buttonStart + 1, 'language control overlaps title at ' + width);
      assert.ok(sizes.buttonWidth >= 40 && sizes.buttonHeight >= 40, 'toggle too small at ' + width);
    }
    await page.locator('#language').click();
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.locator('#language').innerText(), 'JA');
    await page.reload();
    assert.equal(await page.locator('#language').innerText(), 'JA', 'saved choice should override browser language');
    assert.equal(h.errors.length, 0, h.errors.join('; '));
    assert.deepEqual(h.unexpectedRequests, [], 'no external requests');
  } catch (err) { await captureOnFailure(h.page, err, 'mobile-language'); }
  finally { await h.close(); }
});

test('real Parquet file: upload, schema, pagination, sorting, find, CSV and locale', { timeout: 150000 }, async () => {
  const h = await openPage();
  try {
    const page = h.page;
    await loadSample(page);
    assert.equal(await page.locator('#tabs [data-tab]').count(), 1);
    const first = await downloadCsv(page);
    assert.match(first.filename, /sample_snappy-page-1\.csv$/);
    assert.ok(first.value.startsWith('\uFEFF"'), 'UTF-8 BOM plus quoted header');
    assert.ok(first.value.split('\r\n').length > 1);

    const head = page.locator('#data-head th[data-column]').first();
    await head.locator('button').click();
    assert.equal(await page.locator('#data-head th[data-column]').first().getAttribute('aria-sort'), 'ascending');
    const sorted = await downloadCsv(page);
    assert.match(sorted.value, /\r\n/);
    await page.locator('#data-head th[data-column]').first().locator('button').click();
    assert.equal(await page.locator('#data-head th[data-column]').first().getAttribute('aria-sort'), 'descending');

    const candidate = await page.locator('#data-body tr td:not(.rownum)').allTextContents();
    const value = candidate.map(x => x.trim()).find(x => x.length >= 3 && x.toLowerCase() !== 'null');
    assert.ok(value, 'sample must contain searchable content');
    await page.locator('#find-query').fill(value.slice(0, 3));
    assert.notEqual(await page.locator('#find-count').innerText(), '');
    assert.ok(await page.locator('#data-body tr.find-match').count() > 0);
    const beforeToggle = await downloadCsv(page);
    await page.locator('#language').click();
    assert.equal(await page.locator('#language').innerText(), 'EN');
    assert.match(await page.locator('#find-count').innerText(), /一致行/);
    assert.equal((await downloadCsv(page)).value, beforeToggle.value, 'language must not change CSV values/order');
    await page.locator('#language').click();

    const rowCount = Number((await page.locator('#summary').innerText()).match(/Rows\s*([0-9,]+)/)?.[1]?.replaceAll(',', '') || 0);
    assert.ok(rowCount > 1);
    await page.locator('#page-size').selectOption('50');
    await ready(page);
    if (rowCount > 50) {
      await page.locator('#next').click();
      await ready(page);
      assert.match(await page.locator('#page-label').innerText(), /Page 2/);
      const second = await downloadCsv(page);
      assert.match(second.filename, /-page-2\.csv$/);
      await page.locator('#row-jump').fill('1');
      await page.locator('#row-jump').press('Tab');
      await ready(page);
      assert.match(await page.locator('#page-label').innerText(), /Page 1/);
    }
    assert.equal(h.errors.length, 0, h.errors.join('; '));
    assert.deepEqual(h.unexpectedRequests, [], 'no external requests');
  } catch (err) { await captureOnFailure(h.page, err, 'real-parquet'); }
  finally { await h.close(); }
});

test('sample DATE and TIME agree across preview, details, find, row groups and CSV', { timeout: 60000 }, async () => {
  const h = await openPage({ url: pathToFileURL(htmlFile).href });
  try {
    const { page } = h;
    await loadSample(page);
    await page.locator('#find-query').press('Tab');
    const preview = page.getByRole('region', { name: 'Data preview' });
    assert.ok(await preview.evaluate(el => el === document.activeElement && el.scrollWidth > el.clientWidth));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#preview-content .scroll').scrollLeft > 0);
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('[data-sort]').first().evaluate(el => el === document.activeElement));

    const fields = [
      ['event_date', '2026-07-01', '2026-07-25'],
      ['event_time_ms', '00:00:00.123', '23:23:23.123'],
      ['event_time_us', '00:00:00.123456', '23:23:23.123456']
    ];
    const columns = await page.locator('#data-head th').evaluateAll(headers => headers.map(th => th.dataset.column));
    const cells = await page.locator('#data-body tr').first().locator('td').allTextContents();
    await page.locator('[data-row-source="0"]').click();
    for (const [name, value] of fields) {
      assert.equal(cells[columns.indexOf(name)], value, name);
      const detail = page.locator('.field-detail').filter({ has: page.getByText(name, { exact: true }) });
      assert.equal(await detail.locator('pre').innerText(), value);
    }
    await page.locator('#inspect-close').click();
    await page.locator('#find-query').fill('01:01:01.123456');
    assert.equal(await page.locator('.find-current [data-row-source]').getAttribute('data-row-source'), '1');
    const csv = await downloadCsv(page);
    assert.ok(csv.value.includes('"2026-07-01","00:00:00.123","00:00:00.123456","2026-07-01T00:00:00.000000Z"'));
    await page.locator('#groups-button').click();
    for (const [label, min, max] of fields) {
      await page.locator('#group-column').selectOption({ label });
      const row = await page.locator('#inspect-content tbody tr').first().locator('td').allTextContents();
      assert.deepEqual(row.slice(2, 4), [min, max], label);
    }
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unexpectedRequests, []);
  } catch (err) { await captureOnFailure(h.page, err, 'date-time'); }
  finally { await h.close(); }
});

test('keyboard scrolling in file metadata and formula-safe CSV download and copy', { timeout: 60000 }, async () => {
  const h = await openPage({ locale: 'ja-JP' });
  try {
    const { page, context } = h;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(localUrl).origin });
    await page.locator('#file').setInputFiles(path.join(__dirname, 'generated-fixtures', 'export.parquet'));
    await ready(page);
    await page.locator('#groups-button').press('Tab');
    const metadata = page.getByRole('region', { name: 'ファイル情報' });
    assert.ok(await metadata.evaluate(el => el === document.activeElement && el.scrollHeight > el.clientHeight));
    await page.keyboard.press('PageDown');
    await page.waitForFunction(() => document.querySelector('#metadata-content .scroll').scrollTop > 0);

    const first = page.locator('#data-body tr').first().locator('td:not(.rownum)');
    assert.deepEqual(await first.allTextContents(), ['=1+1', '-128', '23:59:59.999999999']);
    const expected = [
      `"'=header","number","time_ns"`,
      `"'=1+1","-128","23:59:59.999999999"`,
      `"'+1+1","-1","00:00:00.000000001"`,
      `"'@SUM(A1)","0","00:00:00.000000000"`,
      `"'-1+1","1",""`
    ].join('\r\n');
    assert.equal((await downloadCsv(page)).value, '\uFEFF' + expected);
    await page.locator('#copy-csv').click();
    await page.waitForFunction(async text => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n') === text,
      expected.replaceAll('\r\n', '\n'));
    await page.locator('[data-sort="time_ns"]').click();
    const order = await page.locator('[data-row-source]').evaluateAll(nodes => nodes.map(n => n.dataset.rowSource));
    assert.deepEqual(order, ['2', '1', '0', '3']);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unexpectedRequests, []);
  } catch (err) { await captureOnFailure(h.page, err, 'metadata-export'); }
  finally { await h.close(); }
});

test('invalid inputs, tab recovery, file:// startup, blocked network', { timeout: 100000 }, async () => {
  const h = await openPage();
  try {
    const page = h.page;
    await page.locator('#file').setInputFiles({ name: 'not-parquet.parquet', mimeType: 'application/octet-stream', buffer: Buffer.from('not a parquet file') });
    await page.waitForFunction(() => document.querySelector('#status')?.classList.contains('error'));
    assert.match(await page.locator('#status').innerText(), /PAR1/);
    assert.equal(await page.locator('#copy-csv').isDisabled(), true);

    await page.locator('#file').setInputFiles({ name: 'header-only.parquet', mimeType: 'application/octet-stream', buffer: Buffer.from('PAR1') });
    await page.waitForFunction(() => document.querySelector('#status')?.classList.contains('error') && /truncated|footer/i.test(document.querySelector('#status')?.textContent));
    assert.equal(await page.locator('#tabs [data-tab]').count(), 2);
    await page.locator('#language').click();
    assert.match(await page.locator('#status').innerText(), /ファイルが途中で切れている/);
    await page.locator('#tabs [data-close]').last().click();
    assert.equal(await page.locator('#tabs [data-tab]').count(), 1);
    await loadSample(page);
    assert.equal(await page.locator('#tabs [data-tab]').count(), 2);
    assert.equal(await page.evaluate(async () => {
      try { await fetch('https://example.com/no-external-connections'); return 'unexpected success'; }
      catch { return 'blocked'; }
    }), 'blocked');
    assert.equal(h.errors.length, 0, h.errors.join('; '));
    assert.deepEqual(h.unexpectedRequests, [], 'no external requests');
  } catch (err) { await captureOnFailure(h.page, err, 'errors-tabs'); }
  finally { await h.close(); }

  const offline = await openPage({ url: pathToFileURL(htmlFile).href, locale: 'ja-JP' });
  try {
    assert.equal(await offline.page.locator('html').getAttribute('lang'), 'ja');
    await loadSample(offline.page);
    assert.equal(offline.errors.length, 0, offline.errors.join('; '));
    assert.deepEqual(offline.unexpectedRequests, [], 'file:// must not need network');
  } catch (err) { await captureOnFailure(offline.page, err, 'offline-file'); }
  finally { await offline.close(); }
});

test('synthetic Parquet codec matrix also renders correct raw bytes and Unicode in Edge', { timeout: 150000 }, async () => {
  const h = await openPage({ width: 390 });
  try {
    for (const codec of ['none', 'snappy', 'gzip', 'brotli', 'zstd', 'lz4']) {
      const fixture = path.join(root, 'e2e', 'generated-fixtures', codec + '.parquet');
      await h.page.locator('#file').setInputFiles(fixture);
      await ready(h.page);
      const firstRow = h.page.locator('#data-body tr').first();
      const values = await firstRow.locator('td:not(.rownum)').allTextContents();
      assert.ok(values.includes('東京-000'), codec + ': Japanese column must remain text');
      assert.ok(values.includes('Uint8Array(3) 0000ff'), codec + ': raw binary must keep 0xFF instead of replacement character');
      assert.match(await h.page.locator('#summary').innerText(), /Row groups\s*8/);
      const saved = await downloadCsv(h.page);
      assert.ok(saved.value.includes('Uint8Array(3) 0000ff'), codec + ': CSV must reflect raw binary summary');
      await h.page.locator('#tabs [data-close]').last().click();
      assert.equal(await h.page.locator('#tabs [data-tab]').count(), 0);
    }
    assert.equal(h.errors.length, 0, h.errors.join('; '));
    assert.deepEqual(h.unexpectedRequests, []);
  } catch (err) { await captureOnFailure(h.page, err, 'codec-browser'); }
  finally { await h.close(); }
});

test('exact values, mobile inspection, schema differences and column statistics', { timeout: 60000 }, async () => {
  const h = await openPage({ width: 390, url: pathToFileURL(htmlFile).href });
  try {
    const { page } = h;
    const fixture = name => path.join(root, 'e2e/generated-fixtures', name + '.parquet');
    await page.locator('#file').setInputFiles([fixture('older-schema'), fixture('precision')]);
    await page.waitForFunction(() => document.querySelector('#tabs .active')?.textContent.includes('precision')
      && !document.querySelector('#download-csv').disabled);
    assert.equal(await page.locator('th[data-column="id"] .type-badge').innerText(), 'int64');
    const csv = await downloadCsv(page);
    assert.match(csv.value, /90071992547409\.93/);
    assert.match(csv.value, /90071992547409\.92/);
    assert.match(csv.value, /1969-12-31T23:59:59\.999999Z/);
    assert.match(csv.value, /1970-01-01T00:00:00\.000123457"/);
    assert.match(csv.value, /1970-01-01T00:00:00\.123456Z/);
    for (const column of ['amount', 'stamp']) {
      await page.locator('[data-sort="' + column + '"]').click();
      const values = await page.locator('[data-row-source]').evaluateAll(nodes => nodes.map(n => n.dataset.rowSource));
      assert.deepEqual(values, ['2', '1', '0']);
    }
    await page.locator('#columns-button').click();
    await page.getByLabel('payload', { exact: true }).uncheck();
    await page.locator('#inspect-close').click();
    assert.equal(await page.locator('th[data-column="payload"]').count(), 0);
    assert.doesNotMatch((await downloadCsv(page)).value, /"payload"/);
    await page.locator('[data-row-source="2"]').click();
    assert.match(await page.locator('#inspect-content').innerText(), /"id": "one"/);
    await page.locator('#inspect-close').click();
    await page.locator('#compare-button').click();
    const diff = await page.locator('#inspect-content').innerText();
    assert.match(diff, /stamp · Changed/);
    assert.match(diff, /payload\.id · Removed/);
    await page.locator('#inspect-close').click();
    await page.locator('[data-view-button][data-view="metadata"]').click();
    await page.locator('#groups-button').click();
    await page.locator('#group-column').selectOption({ label: 'amount' });
    const bounds = await page.locator('#inspect-content tbody tr').first().locator('td').allTextContents();
    assert.deepEqual(bounds.slice(1), ['2','90071992547409.92','90071992547409.93','0']);
    await page.locator('[data-jump-group="1"]').click();
    await page.waitForFunction(() => document.activeElement?.dataset.rowSource === '2');
    assert.ok(await page.locator('#preview-section').isVisible());
    await page.locator('#tabs [data-tab]').first().click();
    await page.locator('[data-view-button][data-view="metadata"]').click();
    await page.locator('#groups-button').click();
    assert.match(await page.locator('#inspect-content tbody').innerText(), /Not recorded/);
    await page.locator('#inspect-close').click();
    await page.locator('#tabs [data-close]').last().click();
    assert.ok(await page.locator('#compare-button').isHidden());
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unexpectedRequests, []);
  } finally { await h.close(); }
});

test('row-group navigation crosses preview pages without rereading the footer', { timeout: 60000 }, async () => {
  const h = await openPage({ width: 390, locale: 'ja-JP' });
  try {
    const { page } = h;
    await loadSample(page);
    const firstRow = await page.locator('#data-body tr').first().boundingBox();
    assert.ok(firstRow.y + firstRow.height < 840, 'first row visible after opening the sample');
    await page.evaluate(() => {
      window.footerReads = 0;
      const slice = File.prototype.slice;
      File.prototype.slice = function(start, end, ...args) {
        if (end === this.size) window.footerReads++;
        return slice.call(this, start, end, ...args);
      };
    });
    await page.locator('[data-view-button][data-view="metadata"]').click();
    await page.locator('#groups-button').click();
    await page.locator('#groups-next').click();
    await page.locator('[data-jump-group="50"]').click();
    await page.waitForFunction(() => document.activeElement?.dataset.rowSource === '1250');
    assert.equal(await page.locator('#row-jump').inputValue(), '13');
    assert.equal(await page.evaluate(() => window.footerReads), 0);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('review regressions: column order, FLOAT16, special floats, full hex and invalid page input', { timeout: 60000 }, async () => {
  const h = await openPage({ locale: 'ja-JP' });
  try {
    const { page, context } = h;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(localUrl).origin });
    const fixture = name => path.join(root, 'e2e/generated-fixtures', name + '.parquet');
    await page.locator('#file').setInputFiles([fixture('review-reordered'), fixture('review-base')]);
    await page.waitForFunction(() => document.querySelector('#tabs .active')?.textContent.includes('review-base')
      && !document.querySelector('#download-csv').disabled);
    assert.equal(await page.locator('th[data-column="half"] .type-badge').innerText(), 'float16');
    assert.match(await page.locator('#schema-body').innerText(), /half\s+float16/);
    const special = '[1,NaN,Infinity,-Infinity,null]';
    assert.ok((await page.locator('#data-body tr').first().innerText()).includes(special));
    const csv = await downloadCsv(page);
    assert.ok(csv.value.includes('"' + special + '"'));
    assert.ok(csv.value.startsWith('\uFEFF"10","2"'));
    await page.locator('#compare-button').click();
    const diff = await page.locator('#inspect-content').innerText();
    assert.match(diff, /列順が異なります/);
    assert.match(diff, /10 · 1 → 2/);
    assert.match(diff, /2 · 2 → 1/);
    assert.doesNotMatch(diff, /一致しています/);
    await page.locator('#inspect-close').click();
    await page.locator('[data-row-source="0"]').click();
    const detail = page.locator('.field-detail').filter({ has: page.getByText('samples', { exact: true }) });
    assert.equal((await detail.locator('pre').innerText()).replace(/\s/g,''), special);
    await page.getByRole('button', { name: '16進数をすべてコピー' }).click();
    const fullHex = Buffer.from(Array.from({length:40}, (_, i) => i)).toString('hex');
    await page.waitForFunction(async hex => await navigator.clipboard.readText() === hex, fullHex);
    await page.locator('#inspect-close').click();
    await page.locator('#next').click();
    await page.locator('[data-row-source="100"]').waitFor();
    const jump = page.locator('#row-jump');
    for (const invalid of ['1.5', '', '0', '-1', '4', '1e2']) {
      await jump.fill(invalid);
      await jump.press('Enter');
      assert.equal(await jump.inputValue(), '2');
      assert.equal(await page.locator('[data-row-source]').first().getAttribute('data-row-source'), '100');
    }
    assert.match((await downloadCsv(page)).filename, /page-2\.csv$/);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.unexpectedRequests, []);
  } finally { await h.close(); }
});
