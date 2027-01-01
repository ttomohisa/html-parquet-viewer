const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Unlike the UI test doubles, exercise the actual bundled Parquet decoder against
// the checked-in sample. The same standalone script powers local file:// use.
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'parquet-viewer.html'), 'utf8');
const begin = html.indexOf('<script type="module">') + '<script type="module">'.length;
const end = html.indexOf('var D = e => document.getElementById(e)', begin);
assert(begin > 0 && end > begin, 'embedded decoder boundaries');
// Include the viewer's column and statistics conversions, without starting the UI.
const hooks = html.indexOf('function decompressLz4Raw(', end);
const hooksEnd = html.indexOf('function emptySession(', hooks);
assert(hooks > end && hooksEnd > hooks, 'application decoder hooks');
const decoder = html.slice(begin, end) + '\n' + html.slice(hooks, hooksEnd);
const sampleBytes = fs.readFileSync(path.join(root, 'assets/sample_snappy.parquet'));

test('bundled standalone decoder opens and pages the real Snappy Parquet sample', { timeout: 15000 }, async () => {
  const context = vm.createContext({
    rawBytes: sampleBytes,
    TextDecoder,
    TextEncoder,
    WebAssembly,
    atob: base64 => Buffer.from(base64, 'base64').toString('binary')
  });
  vm.runInContext(decoder + `
    globalThis.parquetAPI = { Oe, Jt, hn };
    globalThis.parquetFile = {
      byteLength: rawBytes.length,
      async slice(start, end) { return Uint8Array.from(rawBytes.subarray(start, end)).buffer; }
    };
  `, context, { timeout: 10000 });
  const { Oe, Jt, hn } = context.parquetAPI;
  const file = context.parquetFile;
  const metadata = await Oe(file);
  assert.ok(Number(metadata.num_rows) >= 2, 'sample should have at least two rows');
  assert.ok(metadata.row_groups?.length > 0, 'row groups must be decoded');
  assert.ok(metadata.schema?.length > 1, 'schema fields must be decoded');
  const first = await Jt({ file, compressors: hn, metadata, rowStart: 0, rowEnd: 1 });
  const next = await Jt({ file, compressors: hn, metadata, rowStart: 1, rowEnd: 2 });
  assert.equal(first.length, 1);
  assert.equal(next.length, 1);
  assert.ok(Object.keys(first[0]).length > 0, 'sample row has columns');
  assert.deepEqual(Object.keys(first[0]), Object.keys(next[0]), 'schema is stable across page reads');
  for (const [name, row0, row1, upper] of [
    ['event_date', '2026-07-01', '2026-07-02', '2026-07-25'],
    ['event_time_ms', '00:00:00.123', '01:01:01.123', '23:23:23.123'],
    ['event_time_us', '00:00:00.123456', '01:01:01.123456', '23:23:23.123456']
  ]) {
    assert.equal(String(first[0][name]), row0, name);
    assert.equal(String(next[0][name]), row1, name);
    const chunk = metadata.row_groups[0].columns.find(c => c.meta_data.path_in_schema[0] === name);
    const stats = chunk.meta_data.statistics;
    assert.equal(String(stats.min_value ?? stats.min), row0, name + ' lower bound');
    assert.equal(String(stats.max_value ?? stats.max), upper, name + ' upper bound');
  }
});
