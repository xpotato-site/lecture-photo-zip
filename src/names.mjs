import { MAX_FILES, prepareZip } from './zip.mjs';

export const MAX_SUBJECT_BYTES = 120;
const extensions = new Set(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'heic', 'heif', 'avif', 'gif', 'tif', 'tiff', 'bmp']);
const mimeExtensions = new Map(Object.entries({
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heic-sequence': 'heic', 'image/heif': 'heif', 'image/heif-sequence': 'heif',
  'image/avif': 'avif', 'image/gif': 'gif', 'image/tiff': 'tiff', 'image/bmp': 'bmp', 'image/x-ms-bmp': 'bmp'
}));
export const fileAccept = [...Array.from(extensions, ext => `.${ext}`), ...mimeExtensions.keys()].join(',');
const encoder = new TextEncoder();
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;
const trimEdges = value => value.replace(/^[.\s]+|[.\s]+$/gu, '');

export function sanitizeSubject(value) {
  if (typeof value !== 'string') return '';
  const normalized = value.normalize('NFC').replace(/[<>:"|?*\u002f\u005c\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ud800-\udfff]+/gu, '_');
  const clean = trimEdges(normalized);
  const segments = segmenter ? segmenter.segment(clean) : clean;
  let bytes = 0;
  let result = '';
  for (const part of segments) {
    const unit = segmenter ? part.segment : part;
    const length = encoder.encode(unit).length;
    if (bytes + length > MAX_SUBJECT_BYTES) break;
    bytes += length;
    result += unit;
  }
  return trimEdges(result);
}

export function extensionFor(file) {
  const suffix = /\.([A-Za-z0-9]+)$/u.exec(file.name)?.[1].toLowerCase();
  if (extensions.has(suffix)) return suffix;
  const mime = (file.type || '').split(';', 1)[0].trim().toLowerCase();
  return mimeExtensions.get(mime) || null;
}

const pad = (value, width = 2) => String(value).padStart(width, '0');
function timestamp(year, month, day, hour, minute, second) {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > monthDays[month - 1]) return null;
  return `${pad(year, 4)}${pad(month)}${pad(day)}-${pad(hour)}${pad(minute)}${pad(second)}`;
}

export function manualTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (!match || match[0] !== value) return null;
  const [, year, month, day, hour, minute, second = '00'] = match;
  return timestamp(+year, +month, +day, +hour, +minute, +second);
}

export function modifiedTimestamp(milliseconds) {
  if (!Number.isSafeInteger(milliseconds)) return null;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) return null;
  return timestamp(date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
}

export function displayTimestamp(stamp) {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)} ${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}`;
}

function sequenceRange(raw, count) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.length || /\D/u.test(raw))) return null;
  const first = Number(raw);
  const span = Math.max(0, count - 1);
  if (!Number.isSafeInteger(first) || first < 1 || first > Number.MAX_SAFE_INTEGER - span) return null;
  return { first, width: Math.max(3, String(first + span).length) };
}

export function planBatch(files, settings) {
  const errors = [];
  const subject = sanitizeSubject(settings.subject);
  const range = sequenceRange(settings.start, files.length);
  const manual = settings.source === 'manual';
  const modified = settings.source === 'modified';
  const sharedStamp = manual ? manualTimestamp(settings.lectureDate) : null;
  if (!files.length) errors.push('写真を選んでください。');
  if (files.length > MAX_FILES) errors.push(`写真は ${MAX_FILES} 枚までです。`);
  if (!subject) errors.push('整形後の科目名が空です。科目名を入力してください。');
  if (!range) errors.push('開始番号には 1 以上の整数を指定し、末尾の番号を安全な整数の範囲に収めてください。');
  if (!manual && !modified) errors.push('日時の出典を選んでください。');
  if (manual && !sharedStamp) errors.push('年・月・日と時刻が正しい講義日時を入力してください。');
  const rows = files.map((file, index) => {
    const stamp = modified ? modifiedTimestamp(file.lastModified) : sharedStamp;
    const extension = extensionFor(file);
    const issues = [];
    if (!extension) issues.push('対応する画像の拡張子または MIME 型を確認できません。');
    if (modified && !stamp) issues.push('有効なファイル更新日時を取得できません。');
    const name = subject && range && stamp && extension ? `${stamp}_${subject}_${pad(range.first + index, range.width)}.${extension}` : '';
    return { file, name, timestamp: stamp, error: issues.join(' ') };
  });
  const invalidIndex = rows.findIndex(row => row.error);
  if (invalidIndex !== -1) errors.push(`${invalidIndex + 1} 枚目　${rows[invalidIndex].error}`);
  let archive = null;
  if (!errors.length) {
    try { archive = prepareZip(rows); }
    catch (error) { errors.push(error.message); }
  }
  return { subject, rows, errors, archive };
}
