/* ============ 服务器数据同步（多人共用同一份数据） ============
   适用部署：Linux + nginx（发静态页面，/api 反代到 node server.js，数据落 data.json）。

   工作方式（通过 http/https 打开页面时自动探测，探测成功即启用）：
     1) 启动时拉取服务器数据，与本地较新者胜（本地较新则自动推送到服务器）；
     2) 每次编辑（persist）后 0.6 秒自动推送保存到服务器；
     3) 每 10 秒轮询服务器版本号，发现他人修改且本地无待推送修改时自动刷新界面；
     4) 关闭页面前若有未推送修改，用 sendBeacon 补推一次。

   通过 file:// 直接打开页面时探测失败，自动回退原有本地模式，互不影响。
   服务器模式下，「数据文件」本地关联功能仍可用作备份，但以服务器数据为准。
============================================================== */

const SYNC_API = '/api';
const SYNC_POLL_MS = 10000;
const SYNC_SAVE_DELAY = 600;

let _syncOn = false;          // 已探测到服务器接口
let _syncProbing = false;
let _serverVersion = 0;       // 服务器当前版本号
let _syncTimer = null;        // 防抖保存定时器
let _syncSaving = false;      // 正在推送
let _pendingSave = false;     // 推送失败/正在推送期间又有修改
let _localDirty = false;      // 本地有未推送到服务器的修改
let _pollTimer = null;

function syncSupported() {
  return typeof location !== 'undefined' && /^https?:$/.test(location.protocol);
}

/* ---------- 启动探测（在 startApp 中调用） ---------- */
async function probeServerSync() {
  if (!syncSupported() || _syncOn || _syncProbing) return false;
  _syncProbing = true;
  try {
    const res = await fetch(SYNC_API + '/data', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const payload = await res.json();
    _syncOn = true;
    _serverVersion = payload.ver || 0;
    adoptServerData(payload);
    startSyncPolling();
    updateSyncStatus('on');
    return true;
  } catch (e) {
    return false;
  } finally {
    _syncProbing = false;
  }
}

/* 采用服务器数据（服务器较新）；本地较新则推送到服务器 */
function adoptServerData(payload) {
  const data = payload && payload.data;
  const savedAt = (payload && payload.savedAt) || 0;
  if (!data) { // 服务器还没有数据（首次部署）：把本地推上去
    scheduleServerSave();
    return;
  }
  const localAt = S.savedAt || 0;
  if ((savedAt || 0) >= localAt || !localAt) {
    S = normalizeData(data);
    S.savedAt = savedAt || Date.now();
    saveData(S);
    if (typeof refreshApp === 'function') refreshApp();
  } else {
    scheduleServerSave(); // 本地较新（如离线编辑过），推上去覆盖
  }
}

/* ---------- 推送保存（persist 钩子） ---------- */
function scheduleServerSave() {
  if (!_syncOn) return;
  _localDirty = true;
  _pendingSave = true;
  clearTimeout(_syncTimer);
  _syncTimer = setTimeout(pushToServer, SYNC_SAVE_DELAY);
}

async function pushToServer() {
  if (!_syncOn) return;
  if (_syncSaving) return; // 正在推时又有修改，等结束后重试
  _syncSaving = true;
  _pendingSave = false;
  try {
    const res = await fetch(SYNC_API + '/data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ver: _serverVersion, savedAt: S.savedAt, data: S })
    });
    if (res.ok) {
      const payload = await res.json();
      _serverVersion = payload.ver || _serverVersion + 1;
      _localDirty = false;
      updateSyncStatus('on');
    } else {
      _pendingSave = true;
      updateSyncStatus('error');
    }
  } catch (e) {
    _pendingSave = true;
    updateSyncStatus('off');
  } finally {
    _syncSaving = false;
    if (_pendingSave) {
      clearTimeout(_syncTimer);
      _syncTimer = setTimeout(pushToServer, SYNC_SAVE_DELAY);
    }
  }
}

/* ---------- 轮询他人修改 ---------- */
function startSyncPolling() {
  if (_pollTimer) return;
  _pollTimer = setInterval(async () => {
    if (!_syncOn || _pendingSave || _localDirty || _syncSaving) return;
    try {
      const res = await fetch(SYNC_API + '/version', { cache: 'no-store' });
      if (!res.ok) return;
      const { ver } = await res.json();
      if (ver && ver !== _serverVersion) pullFromServer(ver);
    } catch (e) { updateSyncStatus('off'); }
  }, SYNC_POLL_MS);
}

async function pullFromServer(newVer) {
  try {
    const res = await fetch(SYNC_API + '/data', { cache: 'no-store' });
    if (!res.ok) return;
    const payload = await res.json();
    _serverVersion = payload.ver || newVer;
    if (!payload.data) return;
    // 本地无待推送修改，服务器即为最新真相
    S = normalizeData(payload.data);
    S.savedAt = payload.savedAt || S.savedAt;
    saveData(S);
    if (typeof refreshApp === 'function') refreshApp();
    updateSyncStatus('on');
    toast('已同步其他用户的最新修改');
  } catch (e) { /* 下次轮询重试 */ }
}

/* ---------- 状态显示 ---------- */
const SYNC_STATUS_TEXT = { on: '服务器同步', error: '同步失败', off: '服务器未连接' };

function updateSyncStatus(state, detail) {
  const chip = document.getElementById('file-status');
  if (chip) {
    chip.textContent = SYNC_STATUS_TEXT[state] || state;
    chip.className = 'file-chip s-' + (state === 'on' ? 'connected' : state === 'error' ? 'error' : 'none');
    chip.title = detail || '多人共用服务器 data.json，编辑自动保存';
  }
  const hint = document.getElementById('side-hint');
  if (hint && state === 'on') hint.textContent = '服务器共享数据 · 多人实时同步';
}

/* 关闭页面前补推未保存修改 */
window.addEventListener('beforeunload', () => {
  if (!_syncOn || (!_pendingSave && !_localDirty)) return;
  try {
    navigator.sendBeacon(SYNC_API + '/data',
      new Blob([JSON.stringify({ ver: _serverVersion, savedAt: S.savedAt, data: S })], { type: 'text/plain' }));
  } catch (e) { /* 尽力而为 */ }
});
