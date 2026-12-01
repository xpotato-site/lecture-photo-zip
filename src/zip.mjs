export const ARCHIVE_NAME = 'lecture-photos.zip';
export const MAX_FILES = 1000;
export const MAX_ZIP_BYTES = 128 * 1024 * 1024;
const LOCAL = 30;
const CENTRAL = 46;
const END = 22;
const UTF8 = 0x0800;
const WINDOW = 512 * 1024;
const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

export function crc32(bytes, previous = 0) {
  let value = previous ^ 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ table[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}

// Plan only from names and sizes. The browser uses this same layout for preview and output.
export function prepareZip(rows) {
  if (!rows.length || rows.length > MAX_FILES) throw new RangeError(`写真は 1 ～ ${MAX_FILES} 枚の範囲で選んでください。`);
  const entries = [];
  const seen = new Set();
  let localSize = 0;
  let centralSize = 0;
  let payloadBytes = 0;
  for (const { file, name } of rows) {
    if (!name || /[\u0000\u002f\u005c]/u.test(name) || name === '.' || name === '..' || seen.has(name)) throw new Error('ZIP 内のファイル名を一意に確定できません。');
    seen.add(name);
    const nameBytes = encoder.encode(name);
    if (nameBytes.length > 65535) throw new RangeError('ZIP 内のファイル名が長すぎます。');
    const size = file.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('ファイルサイズを確認できません。');
    const overhead = LOCAL + CENTRAL + 2 * nameBytes.length;
    if (size > MAX_ZIP_BYTES - END - localSize - centralSize - overhead) throw new RangeError('ヘッダーを含む ZIP がサイズ上限を超えます。写真を減らしてください。');
    entries.push({ file, nameBytes, offset: localSize, size });
    localSize += LOCAL + nameBytes.length + size;
    centralSize += CENTRAL + nameBytes.length;
    payloadBytes += size;
  }
  return { entries, payloadBytes, centralOffset: localSize, centralSize, totalSize: localSize + centralSize + END };
}

function header(entry, checksum, central) {
  const fixed = central ? CENTRAL : LOCAL;
  const bytes = new Uint8Array(fixed + entry.nameBytes.length);
  const view = new DataView(bytes.buffer);
  let cursor = 0;
  function u16(value) { view.setUint16(cursor, value, true); cursor += 2; }
  function u32(value) { view.setUint32(cursor, value, true); cursor += 4; }
  u32(central ? 0x02014b50 : 0x04034b50);
  if (central) u16(20);
  u16(20);
  u16(UTF8);
  u16(0); // STORE
  u16(0); // DOS time, midnight
  u16(33); // DOS date, 1980-01-01
  u32(checksum);
  u32(entry.size);
  u32(entry.size);
  u16(entry.nameBytes.length);
  u16(0); // Extra field length
  if (central) {
    u16(0); // Comment length
    u16(0); // Starting disk
    u16(0); // Internal attributes
    u32(0); // External attributes
    u32(entry.offset);
  }
  bytes.set(entry.nameBytes, fixed);
  return bytes;
}

function endRecord(layout) {
  const bytes = new Uint8Array(END);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, layout.entries.length, true);
  view.setUint16(10, layout.entries.length, true);
  view.setUint32(12, layout.centralSize, true);
  view.setUint32(16, layout.centralOffset, true);
  return bytes;
}

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('ZIP 作成を中止しました。', 'AbortError');
}
const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));

async function fileChecksum(entry, signal, advance) {
  let checksum = 0;
  for (let start = 0; start < entry.size; start += WINDOW) {
    checkAbort(signal);
    const end = Math.min(start + WINDOW, entry.size);
    const reader = entry.file.slice(start, end).stream().getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    let received = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        checkAbort(signal);
        if (done) break;
        received += value.byteLength;
        checksum = crc32(value, checksum);
        await advance(value.byteLength);
        checkAbort(signal);
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      reader.releaseLock();
    }
    if (received !== end - start) throw new Error('読み取ったサイズが選択時と一致しません。');
  }
  return checksum;
}

export async function createStoreZip(layout, { signal, onProgress } = {}) {
  checkAbort(signal);
  const localParts = [];
  const directory = [];
  let completed = 0;
  let readBytes = 0;
  let lastYield = performance.now();
  const report = () => onProgress?.({ completed, count: layout.entries.length, readBytes, payloadBytes: layout.payloadBytes });
  async function advance(bytes) {
    readBytes += bytes;
    if (performance.now() - lastYield >= 40) {
      report();
      await yieldToUI();
      lastYield = performance.now();
    }
    checkAbort(signal);
  }
  report();
  await yieldToUI();
  for (const entry of layout.entries) {
    checkAbort(signal);
    const checksum = await fileChecksum(entry, signal, advance);
    localParts.push(header(entry, checksum, false), entry.file);
    directory.push(header(entry, checksum, true));
    completed++;
    await advance(0);
  }
  report();
  await yieldToUI();
  checkAbort(signal);
  const archive = new Blob([...localParts, ...directory, endRecord(layout)], { type: 'application/zip' });
  if (archive.size !== layout.totalSize) throw new Error('ZIP のサイズを確認できません。');
  return archive;
}
