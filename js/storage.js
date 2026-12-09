/* ============ 数据落地：JSON 文件自动保存 / 自动读取 ============
   使用 File System Access API（Chrome / Edge 支持）：
   1) 首次在「数据文件」中关联一个本地 .json 文件；
   2) 之后每次编辑（persist）都会自动写入该文件；
   3) 下次打开页面会尝试自动读取该文件（浏览器若要求授权，点一下「恢复连接」即可）。
   不支持该 API 的浏览器，可手动「下载 JSON 备份 / 从 JSON 恢复」。
========================================================================= */

const HANDLE_DB = 'taskmanager-fs';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'dataFile';

let _fileHandle = null;
let _saveTimer = null;
let _restoring = false;

function fsSupported() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/* ---------- IndexedDB 保存文件句柄 ---------- */
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSet(key, val) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readonly');
    const rq = tx.objectStore(HANDLE_STORE).get(key);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function idbDel(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- 读写 JSON 数据文件 ---------- */
function filePayload() {
  return JSON.stringify({ app: 'task-manager', version: 2, savedAt: S.savedAt || Date.now(), data: S }, null, 2);
}

async function writeDataFile(silent) {
  if (!_fileHandle) return false;
  try {
    const writable = await _fileHandle.createWritable();
    await writable.write(new Blob([filePayload()], { type: 'application/json' }));
    await writable.close();
    updateFileStatus('saved');
    return true;
  } catch (e) {
    updateFileStatus('error', e.message);
    if (!silent) toast('写入数据文件失败：' + e.message);
    return false;
  }
}

function scheduleFileSave() {
  if (!_fileHandle || _restoring) return;
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => { writeDataFile(true); }, 600);
}

function parsePayload(text) {
  const obj = JSON.parse(text);
  const data = obj && obj.data ? obj.data : obj;
  if (!data || !Array.isArray(data.tasks)) throw new Error('文件内容不是有效的事项数据');
  return { savedAt: obj.savedAt || 0, data };
}

async function readDataFile() {
  const file = await _fileHandle.getFile();
  return parsePayload(await file.text());
}

/* 读取文件并采用其中较新的数据 */
async function adoptFileIfNewer() {
  const { savedAt, data } = await readDataFile();
  const localAt = S.savedAt || 0;
  if (savedAt > localAt) {
    _restoring = true;
    S = normalizeData(data);
    S.savedAt = savedAt || Date.now();
    saveData(S);
    _restoring = false;
    if (typeof refreshApp === 'function') refreshApp();
    toast('已从数据文件读取最新数据');
  } else {
    await writeDataFile(true);
  }
  updateFileStatus('connected');
}

/* ---------- 关联 / 打开数据文件 ---------- */
async function chooseDataFile(mode) {
  if (!fsSupported()) {
    toast('当前浏览器不支持直接写入本地文件，请使用「下载 JSON 备份」');
    return;
  }
  const types = [{ description: 'JSON 数据文件', accept: { 'application/json': ['.json'] } }];
  try {
    if (mode === 'open') {
      const [handle] = await window.showOpenFilePicker({ types, multiple: false });
      _fileHandle = handle;
      await idbSet(HANDLE_KEY, handle);
      await adoptFileIfNewer();
      toast('已关联数据文件，并读取其中的数据');
    } else {
      const handle = await window.showSaveFilePicker({ suggestedName: 'task-manager-data.json', types });
      _fileHandle = handle;
      await idbSet(HANDLE_KEY, handle);
      const ok = await writeDataFile();
      if (ok) toast('已关联数据文件，后续编辑将自动保存');
      updateFileStatus(ok ? 'connected' : 'error');
    }
    if (typeof closeModal === 'function') closeModal();
    if (typeof refreshApp === 'function') refreshApp();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
      toast('当前打开方式不允许访问本地文件。可改用「下载 JSON 备份」，或通过本地服务（http://localhost:8000）打开页面后再关联文件。');
    } else {
      toast('操作失败：' + (e.message || e));
    }
  }
}

async function disconnectDataFile() {
  _fileHandle = null;
  try { await idbDel(HANDLE_KEY); } catch (e) { }
  updateFileStatus('none');
  toast('已解除数据文件关联（数据仍保存在浏览器本地）');
  if (typeof refreshApp === 'function') refreshApp();
}

/* ---------- 启动时自动恢复连接 ---------- */
/* 无关联文件时，尝试读取同目录下的 data.json（需通过 http 打开） */
async function tryLoadDefaultJsonFile() {
  if (!/^https?:$/.test(location.protocol)) return false;
  try {
    const res = await fetch('data.json', { cache: 'no-store' });
    if (!res.ok) return false;
    const { savedAt, data } = parsePayload(await res.text());
    if ((savedAt || 0) > (S.savedAt || 0)) {
      _restoring = true;
      S = normalizeData(data);
      S.savedAt = savedAt || Date.now();
      saveData(S);
      _restoring = false;
      if (typeof refreshApp === 'function') refreshApp();
      toast('已自动读取同目录 data.json');
    }
    return true;
  } catch (e) { return false; }
}

async function restoreDataFileOnBoot() {
  if (!fsSupported()) {
    await tryLoadDefaultJsonFile();
    updateFileStatus('unsupported');
    return;
  }
  try {
    const handle = await idbGet(HANDLE_KEY);
    if (!handle) {
      const loaded = await tryLoadDefaultJsonFile();
      updateFileStatus(loaded ? 'connected' : 'none');
      return;
    }
    _fileHandle = handle;
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      await adoptFileIfNewer();
    } else {
      updateFileStatus('need-permission');
      showReconnectBanner(handle);
    }
  } catch (e) {
    updateFileStatus('none');
  }
}

async function reconnectDataFile() {
  if (!_fileHandle) { chooseDataFile('save'); return; }
  try {
    const perm = await _fileHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      hideReconnectBanner();
      await adoptFileIfNewer();
      toast('数据文件已重新连接，自动保存已开启');
    } else {
      toast('未获得文件授权，数据暂存在浏览器本地');
    }
  } catch (e) {
    toast('连接失败：' + e.message);
  }
}

function showReconnectBanner(handle) {
  if (document.getElementById('fs-banner')) return;
  const name = handle && handle.name ? handle.name : '数据文件';
  const div = document.createElement('div');
  div.id = 'fs-banner';
  div.className = 'fs-banner';
  div.innerHTML = `💾 检测到已关联的数据文件 <b>${escapeHtml(name)}</b>
    <button class="btn sm primary" onclick="reconnectDataFile()">恢复连接</button>
    <button class="btn sm" onclick="hideReconnectBanner()">稍后</button>`;
  document.body.appendChild(div);
}
function hideReconnectBanner() {
  const el = document.getElementById('fs-banner');
  if (el) el.remove();
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- 状态展示 ---------- */
const FS_STATUS_TEXT = {
  connected: '已连接 · 自动保存',
  saved: '已保存',
  'need-permission': '待授权',
  none: '未关联文件',
  unsupported: '浏览器不支持',
  error: '保存失败'
};

function updateFileStatus(state, detail) {
  const chip = document.getElementById('file-status');
  if (chip) {
    const text = FS_STATUS_TEXT[state] || state;
    chip.textContent = text;
    chip.className = 'file-chip s-' + state;
    chip.title = detail || (fsSupported() ? '编辑后自动写入 JSON 文件' : '请使用「下载 JSON 备份」');
  }
  const modalBody = document.getElementById('fs-modal-status');
  if (modalBody) modalBody.innerHTML = renderFileStatusBlock(state, detail);
}

function renderFileStatusBlock(state, detail) {
  const supported = fsSupported();
  const name = _fileHandle ? _fileHandle.name : '';
  return `
    <div class="fs-status ${state || ''}">
      <span class="dot-led"></span>
      <div>
        <div style="font-weight:600">${state === 'connected' || state === 'saved' ? '已连接：' + escapeHtml(name) : (FS_STATUS_TEXT[state] || '未关联数据文件')}</div>
        <div class="muted tiny">${supported
      ? '关联后，每次编辑都会在 0.6 秒后自动写入该 JSON 文件；下次打开页面会自动读取。'
      : '当前浏览器不支持自动写入本地文件，请使用下方的「下载 JSON 备份 / 从 JSON 恢复」。'}</div>
        ${detail ? `<div class="muted tiny">${escapeHtml(detail)}</div>` : ''}
      </div>
    </div>`;
}

/* ---------- 手动 JSON 备份 / 恢复 ---------- */
function exportJSON() {
  const blob = new Blob([filePayload()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `task-manager-data_${fmtDate(Date.now())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('JSON 备份已下载');
}

function importJSON(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    input.value = '';
    try {
      const { data } = parsePayload(e.target.result);
      S = normalizeData(data);
      S.savedAt = Date.now();
      saveData(S);
      if (typeof closeModal === 'function') closeModal();
      if (typeof refreshApp === 'function') refreshApp();
      toast('数据已从 JSON 文件恢复');
    } catch (err) {
      toast('恢复失败：' + err.message);
    }
  };
  reader.readAsText(file, 'utf-8');
}

/* ---------- 数据文件弹窗 ---------- */
function openDataFileModal() {
  const supported = fsSupported();
  openModal('数据文件（自动保存）', `
    <div id="fs-modal-status">${renderFileStatusBlock(_fileHandle ? 'connected' : (supported ? 'none' : 'unsupported'), '')}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn primary" ${supported ? '' : 'disabled'} onclick="chooseDataFile('save')">选择 / 新建 JSON 文件</button>
      <button class="btn" ${supported ? '' : 'disabled'} onclick="chooseDataFile('open')">打开已有 JSON 文件</button>
      ${_fileHandle ? `<button class="btn danger" onclick="disconnectDataFile()">解除关联</button>` : ''}
    </div>
    <hr style="border:none;border-top:1px solid var(--line)"/>
    <div class="muted tiny">兼容方案（所有浏览器可用）：</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" onclick="exportJSON()">⬇ 下载 JSON 备份</button>
      <button class="btn" onclick="document.getElementById('json-file').click()">⬆ 从 JSON 恢复</button>
      <input type="file" id="json-file" accept=".json,application/json" hidden onchange="importJSON(this)"/>
    </div>
    ${supported ? '' : '<div class="muted tiny" style="color:var(--orange)">建议使用 Chrome / Edge 浏览器以启用自动保存到文件。</div>'}
  `, `<button class="btn" onclick="closeModal()">关闭</button>`);
}
