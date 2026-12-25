'use strict';
// Runs without Cloudflare credentials, on a fresh runner and browser profile.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

function previewTarget(url, name, digest) {
  assert.match(name, /^r[1-9]\d*-pr-[1-9]\d*$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  const origin = 'https://' + name + '-bk-previews.ttomohisa.workers.dev';
  assert.ok(url === origin || url === origin + '/', 'Unexpected Cloudflare preview URL');
  return origin + '/';
}

function verifyHTML(status, body, digest) {
  assert.equal(status, 200, 'Preview returned HTTP ' + status);
  assert.equal(createHash('sha256').update(body).digest('hex'), digest, 'Deployed HTML digest mismatch');
}

async function waitForDeployment(url, digest) {
  // A reused preview URL can serve the preceding commit while deployment propagates.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(15000)});
      verifyHTML(response.status, Buffer.from(await response.arrayBuffer()), digest);
      return;
    } catch (error) {
      if (attempt === 12) throw error;
      console.log('Waiting for the current preview (' + attempt + '/12)');
      await delay(5000);
    }
  }
}

async function checkAbout(page, dialog, language) {
  const ja = language === 'ja';
  const footer = page.locator('[data-bk-footer]');
  const info = dialog.locator('[data-bk-about]');
  // A PR opened before this migration may still be waiting for review.
  if (!await info.count() && !await footer.count()) return;
  assert.equal(await info.count(), 1, 'Missing About section');
  assert.equal(await footer.count(), 1, 'Expected exactly one footer');
  const summary = info.locator(':scope > summary');
  assert.equal((await summary.innerText()).trim(), ja ? 'アプリ情報' : 'About this app');
  assert.ok(!await info.evaluate(node => node.open), 'About must start collapsed');
  await summary.click();
  const version = await info.locator('[data-bk-info]').getAttribute('data-version');
  assert.ok(version && (await info.innerText()).includes(version), 'Missing release version');
  const header = await page.locator('[data-bk-action="help"]:visible').first().evaluate(node =>
    node.closest('header,[role="banner"],.app-header,.mobile-header')?.innerText || '');
  assert.ok(!header.includes(version), 'Keep the release version outside the header');
  assert.match(await info.innerText(), /\d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  const desktop = page.viewportSize().width > 820;
  assert.equal(await footer.isVisible(), desktop, 'Unexpected footer breakpoint');
  if (desktop) {
    assert.ok((await footer.innerText()).includes('v' + version), 'Footer and Help disagree');
    assert.match(await footer.innerText(), ja ? /アプリ本体|ライセンス/ : /App license|Licenses/);
  }
  const button = info.getByRole('button', {name: ja ? 'バージョン情報をコピー' : 'Copy version info', exact: true});
  await button.waitFor({state:'visible',timeout:6000});
  assert.equal(await button.count(), 1, 'Copy version info control');
  const license = info.locator('[data-bk-license]');
  await license.locator(':scope > summary').click();
  const original = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../LICENSE'), 'utf8');
  const norm = text => text.replace(/\s+/gu, '');
  const text = license.locator('pre').first();
  await text.waitFor({state:'visible'});
  const expected = norm(original);
  await page.waitForFunction(value => {
    const pre = document.querySelector('[data-bk-license] pre');
    return pre?.textContent.replace(/\s+/gu, '').includes(value);
  }, expected, {timeout: 7000});
  assert.ok(expected.length > 800 && norm(await text.innerText()).includes(expected), 'Missing original license text');
  assert.ok(await text.evaluate(node => node.scrollWidth <= node.clientWidth + 2), 'Overflow in license text');
  await license.locator(':scope > summary').click();
  await summary.click();
}


async function checkHeader(page, lang, language, help, dialog) {
  // Older PRs can still use the previous header. Their interaction tests run below.
  if (!await page.locator('[data-bk-actions]').count()) return;
  const target = lang === 'ja' ? 'EN' : 'JA';
  const switchLabel = lang === 'ja' ? '英語に切り替え' : 'Switch to Japanese';
  const helpLabel = lang === 'ja' ? '使い方と注意事項' : 'How to use & notes';
  assert.equal((await language.innerText()).trim(), target);
  assert.equal(await help.getAttribute('aria-controls'), await dialog.getAttribute('id'));
  assert.equal(await help.getAttribute('aria-haspopup'), 'dialog');
  for (const [control, action, label] of [[language, 'language', switchLabel], [help, 'help', helpLabel]]) {
    assert.equal(await control.getAttribute('data-bk-action'), action);
    assert.equal(await control.getAttribute('aria-label'), label);
    assert.equal(await control.getAttribute('title'), label);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const [left, right, icon] = await Promise.all([
    language.boundingBox(), help.boundingBox(), help.locator('svg').boundingBox()
  ]);
  const gap = await page.evaluate(() => matchMedia('(max-width: 680px), (pointer: coarse)').matches ? 8 : 16);
  for (const rect of [left, right]) {
    assert.ok(rect && Math.abs(rect.width - 44) < 1 && Math.abs(rect.height - 44) < 1, 'Expected 44px buttons');
    assert.ok(rect.x >= -1 && rect.x + rect.width <= page.viewportSize().width + 1, 'Button off screen');
  }
  assert.ok(icon && Math.abs(icon.width - 20) < 1 && Math.abs(icon.height - 20) < 1, 'Expected 20px Help icon');
  assert.ok(Math.abs(left.y - right.y) < 1 && Math.abs(right.x - left.x - left.width - gap) < 1,
    'Expected language and Help side by side in that order');
}

async function checkControls(page) {
  const language = page.locator('#language');
  const file = page.locator('#choose-file');
  const help = page.locator('#helpButton');
  const dialog = page.locator('#helpDialog');
  await language.waitFor();
  await file.waitFor();
  assert.ok((await page.title()).trim(), 'Empty title');
  const initial = await page.evaluate(() => document.documentElement.lang.split('-')[0]);
  assert.ok(['ja','en'].includes(initial));
  const labels = new Set();
  for (const lang of [initial, initial === 'ja' ? 'en' : 'ja']) {
    await page.locator('html[lang|="' + lang + '"]').waitFor({state:'attached'});
    labels.add((await file.innerText()).trim());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Horizontal overflow in ' + lang);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), file.click()]);
    assert.equal(await chooser.element().getAttribute('id'), 'file');
    await chooser.setFiles([]);
    if (await help.count()) {
      await checkHeader(page, lang, language, help, dialog);
      await help.press('Enter');
      await dialog.waitFor({state:'visible'});
      await checkAbout(page, dialog, lang);
      assert.equal(await dialog.locator('h2').innerText(), lang === 'ja' ? '使い方と注意事項' : 'How to use & notes');
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Horizontal help overflow');
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.ok(await help.evaluate(el => el === document.activeElement), 'Help focus was lost');
    }
    await language.click();
  }
  await page.locator('html[lang|="' + initial + '"]').waitFor({state:'attached'});
  assert.equal(labels.size, 2, 'Choose file was not localized');
}

async function checkViewport(browser, url, digest, width, height) {
  const context = await browser.newContext({
    viewport:{width, height}, hasTouch:width <= 620, locale:'ja-JP',
    serviceWorkers:'block', acceptDownloads:false, reducedMotion:'reduce'
  });
  const page = await context.newPage();
  const label = browser.browserType().name() + '-' + width;
  const problems = [];
  try {
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => problems.push('uncaught exception'));
    page.on('console', message => {
      if (message.type() === 'error') problems.push('console error');
    });
    let initial = true, verified = false;
    await context.route(/^https?:\/\//i, async route => {
      const request = route.request();
      if (initial && request.isNavigationRequest() && request.method() === 'GET' && request.url() === url) {
        initial = false;
        // Large documents can be evicted from the browser's response cache.
        // Verify the actual bytes first, then deliver that same response to the page.
        try {
          // Firefox advertises zstd, which this Playwright request client cannot decode.
          const response = await route.fetch({headers:{'accept-encoding':'gzip'}, maxRedirects:0, timeout:45000});
          verifyHTML(response.status(), await response.body(), digest);
          verified = true;
          await route.fulfill({response});
        } catch (error) {
          console.error('HTML verification failed:', error.message.split('\n')[0]);
          await route.abort().catch(() => {});
        }
        return;
      }
      problems.push('unexpected ' + request.resourceType() + ' request');
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => {
      problems.push('unexpected WebSocket');
      return socket.close();
    });
    const response = await page.goto(url, {waitUntil:'load', timeout:60000});
    assert.ok(response && response.url() === url && !response.request().redirectedFrom(), 'Unexpected navigation');
    assert.ok(verified, 'The published document was not verified');
    await checkControls(page);
    assert.deepEqual(problems, [], 'Browser errors or additional requests');
    console.log('PASS', label, 'HTML, ja/en, file chooser, help, layout, network');
  } catch (error) {
    await page.screenshot({path:'test-results/preview-browser/' + label + '.png', timeout:5000}).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  const {PREVIEW_URL, PREVIEW_NAME, HTML_SHA256} = process.env;
  const url = previewTarget(PREVIEW_URL, PREVIEW_NAME, HTML_SHA256);
  await waitForDeployment(url, HTML_SHA256);
  const {chromium, firefox, webkit} = require('playwright');
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
        try {
          await checkViewport(browser, url, HTML_SHA256, width, height);
        } catch (error) {
          console.error('FAIL', engine.name(), width, error.message.split('\n')[0]);
          process.exitCode = 1;
        }
      }
    } finally {
      await browser.close();
    }
  }
}

module.exports = {previewTarget, verifyHTML, checkViewport};
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
