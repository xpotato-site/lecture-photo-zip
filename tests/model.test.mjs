import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { planBatch, manualTimestamp, modifiedTimestamp, sanitizeSubject, extensionFor, MAX_SUBJECT_BYTES } from '../src/names.mjs';
import { crc32, createStoreZip, prepareZip, MAX_FILES, MAX_ZIP_BYTES } from '../src/zip.mjs';

const defaults = { source: 'manual', subject: '講義', lectureDate: '2024-02-29T09:07', start: '1' };
const settings = patch => ({ ...defaults, ...patch });
const image = (name = 'photo.JPG', bytes = [1, 2, 3], options = {}) => new File([Uint8Array.from(bytes)], name, { lastModified: 0, ...options });
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

test('manual wall-clock components stay literal, including leap years and omitted seconds', () => {
  assert.equal(manualTimestamp('2000-02-29T00:00'), '20000229-000000');
  assert.equal(manualTimestamp('0001-01-01T00:00'), '00010101-000000');
  assert.equal(manualTimestamp('2024-12-31T23:59:58'), '20241231-235958');
  for (const value of ['', '0000-01-01T00:00', '1900-02-29T12:00', '2023-02-29T14:00', '2024-04-31T00:00', '2024-13-01T00:00', '2024-01-00T00:00', '2024-01-01', '2024-01-01T24:00', '2024-01-01T00:60', '2024-01-01T00:00:60', '2024-01-01T00:00Z', '2024-01-01T00:00\n']) {
    assert.equal(manualTimestamp(value), null, String(value));
  }
});

test('modified mode uses each local Date and manual mode uses one lecture time', () => {
  const first = image('a.jpg', [], { lastModified: new Date(2022, 8, 1, 23, 4, 5, 678).getTime() });
  const second = image('b.jpg', [], { lastModified: new Date(2022, 8, 2, 0, 1, 2).getTime() });
  const files = [first, second];
  assert.deepEqual(planBatch(files, settings({ source: 'modified', lectureDate: '' })).rows.map(r => r.timestamp), ['20220901-230405', '20220902-000102']);
  assert.deepEqual(planBatch(files, defaults).rows.map(r => r.timestamp), ['20240229-090700', '20240229-090700']);
  assert.ok(modifiedTimestamp(0));
  for (const value of [undefined, null, NaN, Infinity, '', 8640000000000001]) assert.equal(modifiedTimestamp(value), null);
  const invalid = image('unknown.jpg', [], { lastModified: 8640000000000001 });
  assert.equal(planBatch([invalid], settings({ source: 'modified' })).archive, null);
  assert.equal(planBatch(files, settings({ lectureDate: '' })).archive, null);
  assert.equal(planBatch(files, settings({ source: 'unknown' })).archive, null);
});

test('subject normalization, punctuation, byte budget and grapheme boundary', () => {
  assert.equal(sanitizeSubject(' .. は\u3099/実験\\A:*?  .. '), 'ば_実験_A_');
  assert.equal(sanitizeSubject('物\u0000理\u202e学'), '物_理_学');
  assert.equal(sanitizeSubject('a\ud800b'), 'a_b');
  assert.equal(sanitizeSubject(' .　. '), '');
  const prefix = '講'.repeat(39);
  assert.equal(sanitizeSubject(prefix + '𠮷田'), prefix);
  const family = '👩‍👩‍👧';
  assert.equal(sanitizeSubject('講'.repeat(38) + family), '講'.repeat(38));
  assert.equal(sanitizeSubject('科'.repeat(200)), '科'.repeat(40));
  assert.equal(encoder.encode(sanitizeSubject('科'.repeat(200))).length, MAX_SUBJECT_BYTES);
});

test('extensions preserve recognized suffixes and use recognized MIME as fallback', () => {
  assert.equal(extensionFor(image('A.JPEG', [], { type: 'image/png' })), 'jpeg');
  assert.equal(extensionFor(image('A.HEIC')), 'heic');
  assert.equal(extensionFor(image('image', [], { type: 'image/avif' })), 'avif');
  assert.equal(extensionFor(image('lecture.data', [], { type: 'image/tiff' })), 'tiff');
  assert.equal(planBatch([image('unknown.dat')], defaults).archive, null);
});

test('order, repeated selections, width and safe integer boundaries', () => {
  const a = image('same.JPG', [11]);
  const b = image('same.JPG', [22]);
  const planned = planBatch([b, a, b], defaults);
  assert.deepEqual(planned.errors, []);
  assert.deepEqual(planned.rows.map(r => r.name), ['20240229-090700_講義_001.jpg', '20240229-090700_講義_002.jpg', '20240229-090700_講義_003.jpg']);
  assert.equal(planned.rows[0].file, b);
  assert.equal(planBatch([a, b], defaults).rows[0].file, a);
  const crossing = planBatch([a, b], settings({ start: 999 }));
  assert.match(crossing.rows[0].name, /_0999\.jpg$/u);
  assert.match(crossing.rows[1].name, /_1000\.jpg$/u);
  const thousand = planBatch(Array(1000).fill(a), defaults);
  assert.ok(thousand.archive);
  assert.match(thousand.rows[0].name, /_0001\.jpg$/u);
  assert.match(thousand.rows.at(-1).name, /_1000\.jpg$/u);
  assert.ok(planBatch([a], settings({ start: String(Number.MAX_SAFE_INTEGER) })).archive);
  assert.equal(planBatch([a, b], settings({ start: Number.MAX_SAFE_INTEGER })).archive, null);
  for (const start of ['', '1e1', '2.5', '1\n', 0, -1, Number.MAX_SAFE_INTEGER + 1]) assert.equal(planBatch([a], settings({ start })).archive, null);
  assert.equal(planBatch([], defaults).archive, null);
  assert.equal(planBatch([a], settings({ subject: ' . ' })).archive, null);
  assert.equal(planBatch(Array(MAX_FILES + 1).fill(a), defaults).archive, null);
});

test('ZIP limit counts encoded names and both headers even for compressible content', () => {
  const block = new Blob([new Uint8Array(1024 * 1024)]);
  const full = new File(Array(MAX_ZIP_BYTES / block.size).fill(block), 'large.jpg');
  const name = '講義.jpg';
  const overhead = prepareZip([{ name, file: full.slice(0, 0) }]).totalSize;
  const layoutAt = size => prepareZip([{ name, file: full.slice(0, size) }]);
  assert.equal(layoutAt(MAX_ZIP_BYTES - overhead).totalSize, MAX_ZIP_BYTES);
  assert.throws(() => layoutAt(MAX_ZIP_BYTES - overhead + 1), /サイズ上限/u);
});

test('standard CRC32 check value, including continuation over chunks', () => {
  const bytes = encoder.encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
  assert.equal(crc32(bytes.subarray(4), crc32(bytes.subarray(0, 4))), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test('UTF-8 local and central records point to complete STORE payloads, followed by EOCD', async () => {
  const payloads = [Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 8, 69, 120, 105, 102, 0, 0, 0xff, 0xd9), encoder.encode('123456789'), new Uint8Array()];
  const plan = planBatch(payloads.map(bytes => image('元の名前.JPEG', bytes)), defaults);
  const blob = await createStoreZip(plan.archive);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  const end = bytes.length - 22;
  assert.equal(u32(end), 0x06054b50);
  assert.equal(u16(end + 8), payloads.length);
  assert.equal(u16(end + 10), payloads.length);
  assert.equal(u16(end + 20), 0);
  const centralStart = u32(end + 16);
  assert.equal(centralStart + u32(end + 12), end);
  let local = 0;
  let central = centralStart;
  for (const [index, payload] of payloads.entries()) {
    assert.equal(u32(local), 0x04034b50);
    assert.equal(u32(central), 0x02014b50);
    assert.equal(u32(central + 42), local);
    assert.equal(u16(local + 6), 0x0800);
    assert.equal(u16(central + 8), 0x0800);
    assert.equal(u16(local + 8), 0);
    assert.equal(u16(central + 10), 0);
    assert.equal(u32(local + 14), crc32(payload));
    assert.equal(u32(central + 16), crc32(payload));
    for (const offset of [local + 18, local + 22, central + 20, central + 24]) assert.equal(u32(offset), payload.length);
    const length = u16(local + 26);
    const localName = bytes.subarray(local + 30, local + 30 + length);
    assert.equal(decoder.decode(localName), plan.rows[index].name);
    assert.equal(u16(central + 28), length);
    assert.deepEqual(bytes.subarray(central + 46, central + 46 + length), localName);
    const data = local + 30 + length + u16(local + 28);
    assert.deepEqual(bytes.subarray(data, data + payload.length), payload);
    local = data + payload.length;
    central += 46 + length + u16(central + 30) + u16(central + 32);
  }
  assert.equal(local, centralStart);
  assert.equal(central, end);
  assert.equal(bytes.length, plan.archive.totalSize);
});

test('abort before work and during generation rejects without returning an archive', async () => {
  const file = image();
  const layout = planBatch([file], defaults).archive;
  const before = new AbortController();
  before.abort();
  await assert.rejects(createStoreZip(layout, { signal: before.signal }), { name: 'AbortError' });
  const during = new AbortController();
  let read = 0;
  await assert.rejects(createStoreZip(layout, {
    signal: during.signal,
    onProgress(progress) {
      read = progress.readBytes;
      if (read > 0) during.abort();
    }
  }), { name: 'AbortError' });
  assert.ok(read > 0);
});
