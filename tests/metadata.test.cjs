// Removing or misdescribing the distributable/runtime metadata must fail this contract.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
test('app metadata describes the existing standalone output and network policy', () => {
  assert.ok(fs.existsSync(path.join(root, 'app.config.json')), 'app.config.json is required');
  const config = JSON.parse(read('app.config.json'));
  assert.equal(config.build?.output, 'parquet-viewer.html');
  assert.equal(config.build?.blockRuntimeNetwork, true);
  assert.equal(Object.hasOwn(config, 'versionPolicy'), false, 'versioned apps must omit versionPolicy for registry compatibility');
  assert.equal(config.version, '1.1.2');
  assert.match(config.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.match(read('parquet-viewer.html'), /connect-src 'none'/);
});

test('About and Copy version info use the same release version and UTC time', () => {
  const html = read('parquet-viewer.html');
  const { version } = JSON.parse(read('app.config.json'));
  const about = html.match(/<details\b[^>]*data-bk-about\b[\s\S]*?<div data-bk-info[^>]*>/)?.[0];
  assert.ok(about, 'About must include its copy data');
  const built = about.match(/data-built="([^"]+)"/)?.[1];
  assert.match(built, /^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
  assert.ok(about.includes('data-version="' + version + '"'));
  assert.ok(about.includes('<dd>' + version + '</dd>'));
  assert.equal(about.match(/<dd data-bk-time>([^<]+)<\/dd>/)?.[1], built);
  assert.ok(html.includes('<span>v' + version + '</span>'), 'footer version');
});
