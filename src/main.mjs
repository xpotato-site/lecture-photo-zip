import { planBatch, fileAccept, MAX_SUBJECT_BYTES, displayTimestamp } from './names.mjs';
import { createStoreZip, MAX_FILES, MAX_ZIP_BYTES, ARCHIVE_NAME } from './zip.mjs';

const byId = id => document.getElementById(id);
const inputs = byId('inputs');
const photos = byId('photos');
const subject = byId('subject');
const cleanSubject = byId('clean-subject');
const copySubject = byId('copy-subject');
const source = byId('date-source');
const lectureDate = byId('lecture-date');
const start = byId('start');
const clear = byId('clear-list');
const list = byId('file-list');
const download = byId('download');
const cancel = byId('cancel');
const status = byId('status');
const queue = [];
let views = [];
let plan;
let active = null;
const mib = bytes => bytes / (1024 * 1024);

photos.accept = fileAccept;
byId('subject-limit').textContent = String(MAX_SUBJECT_BYTES);
byId('batch-limit').textContent = `上限は ${MAX_FILES} 枚、ファイル名やヘッダーを含む ZIP 全体で ${mib(MAX_ZIP_BYTES)} MiB です。`;

function paragraph(parent, className) {
  const node = document.createElement('p');
  node.className = className;
  parent.append(node);
  return node;
}

function rebuildRows() {
  const fragment = document.createDocumentFragment();
  views = queue.map((file, index) => {
    const row = document.createElement('li');
    row.className = 'file-row';
    const info = document.createElement('div');
    info.className = 'file-info';
    const name = paragraph(info, 'planned-name');
    paragraph(info, 'original-name').textContent = `${index + 1} 枚目の元の名前　${file.name}`;
    const time = paragraph(info, 'source-time');
    const error = paragraph(info, 'row-error');
    const controls = document.createElement('div');
    controls.className = 'row-actions';
    for (const [action, label] of [['up', '上へ'], ['down', '下へ'], ['remove', '削除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = action;
      button.dataset.index = String(index);
      button.textContent = label;
      button.setAttribute('aria-label', `${index + 1} 枚目を${label}`);
      button.disabled = (action === 'up' && index === 0) || (action === 'down' && index === queue.length - 1);
      controls.append(button);
    }
    row.append(info, controls);
    fragment.append(row);
    return { name, time, error };
  });
  list.replaceChildren(fragment);
}

function syncControls() {
  inputs.disabled = active !== null;
  download.disabled = active !== null || !plan.archive;
  cancel.disabled = active === null || active.signal.aborted;
  clear.disabled = queue.length === 0;
  copySubject.disabled = !plan.subject;
}

function refresh(queueChanged = false) {
  const manual = source.value === 'manual';
  byId('manual-field').hidden = !manual;
  lectureDate.disabled = !manual;
  plan = planBatch(queue, { subject: subject.value, source: source.value, lectureDate: lectureDate.value, start: start.value });
  cleanSubject.value = plan.subject;
  if (queueChanged) rebuildRows();
  const label = source.selectedOptions[0].textContent;
  plan.rows.forEach((row, index) => {
    const view = views[index];
    view.name.textContent = row.name || 'ファイル名は未確定です';
    view.time.textContent = `${label}　${row.timestamp ? displayTimestamp(row.timestamp) : '未確定'}`;
    view.error.textContent = row.error;
    view.error.hidden = !row.error;
  });
  byId('empty').hidden = queue.length > 0;
  byId('queue-summary').textContent = plan.archive ? `${queue.length} 枚 ／ ZIP ${plan.archive.totalSize.toLocaleString('ja-JP')} バイト` : `${queue.length} 枚`;
  status.textContent = plan.errors[0] || `${queue.length} 枚のファイル名が確定しました。ZIP を保存できます。`;
  syncControls();
}

photos.addEventListener('change', () => {
  if (active || !photos.files?.length) return;
  if (photos.files.length > MAX_FILES - queue.length) {
    photos.value = '';
    status.textContent = `今回の選択を追加すると ${MAX_FILES} 枚を超えます。追加する枚数を減らしてください。現在の一覧は ${queue.length} 枚です。`;
    return;
  }
  queue.push(...photos.files);
  photos.value = '';
  refresh(true);
});

for (const control of [subject, lectureDate, start]) control.addEventListener('input', () => refresh());
source.addEventListener('change', () => refresh());
clear.addEventListener('click', () => {
  if (active) return;
  queue.length = 0;
  refresh(true);
  photos.focus();
});
list.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (active || !button || button.disabled) return;
  const index = Number(button.dataset.index);
  const action = button.dataset.action;
  let next = index;
  if (action === 'remove') {
    queue.splice(index, 1);
    next = Math.min(index, queue.length - 1);
  } else {
    next = action === 'up' ? index - 1 : index + 1;
    [queue[index], queue[next]] = [queue[next], queue[index]];
  }
  refresh(true);
  const row = list.children[next];
  const target = row?.querySelector(`[data-action="${action}"]:enabled`) || row?.querySelector('button:enabled') || photos;
  target.focus();
});
copySubject.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(cleanSubject.value);
    status.textContent = '整形後の科目名をコピーしました。';
  } catch {
    cleanSubject.focus();
    cleanSubject.select();
    status.textContent = '整形後の科目名を選択しました。端末のコピー操作を使ってください。';
  }
});

function saveArchive(blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = ARCHIVE_NAME;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

cancel.addEventListener('click', () => {
  if (!active) return;
  active.abort();
  cancel.disabled = true;
  status.textContent = 'ZIP 作成を中止しています。';
});
download.addEventListener('click', async () => {
  if (active || !plan.archive) return;
  const controller = new AbortController();
  const archive = plan.archive;
  active = controller;
  syncControls();
  cancel.focus();
  status.textContent = 'ZIP の作成を開始しています。';
  try {
    const blob = await createStoreZip(archive, {
      signal: controller.signal,
      onProgress({ completed, count, readBytes, payloadBytes }) {
        status.textContent = `ZIP 作成中　${completed} / ${count} 枚完了　${mib(readBytes).toFixed(1)} / ${mib(payloadBytes).toFixed(1)} MiB`;
      }
    });
    if (controller.signal.aborted) throw new DOMException('中止しました。', 'AbortError');
    saveArchive(blob);
    status.textContent = `${ARCHIVE_NAME} のダウンロードを開始しました。`;
  } catch (error) {
    status.textContent = controller.signal.aborted ? 'ZIP 作成を中止しました。一覧から再開できます。' : `ZIP を作成できませんでした。写真を再選択してお試しください。${error.message || ''}`;
  } finally {
    active = null;
    syncControls();
    download.focus();
  }
});
refresh(true);
