#!/usr/bin/env node
/* ============ 项目任务管理 · 数据服务 ============
   零依赖（仅 Node 内置模块，Node >= 16 即可）。

   职责：
     1) 读写同目录 data.json —— 所有用户共用这一份数据；
     2) 提供 /api/data（GET 读、POST 写）、/api/version 接口；
     3) 顺带可发送静态页面（独立跑也行，但推荐 nginx 发静态、/api 反代到本服务）。

   启动：
     node server.js                       # 默认监听 127.0.0.1:3000
     PORT=3000 HOST=0.0.0.0 node server.js

   环境变量：
     PORT        监听端口（默认 3000）
     HOST        监听地址（默认 127.0.0.1，nginx 反代场景无需对外）
     DATA_FILE   数据文件路径（默认同目录 data.json）
     PUBLIC_DIR  静态文件目录（默认脚本所在目录）

   安全：每次保存前会把旧数据备份为 data.json.bak；写入采用临时文件 + 原子重命名。
==================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = __dirname;
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data.json');
const PUBLIC_DIR = process.env.PUBLIC_DIR || ROOT;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

let state = null;   // { savedAt, data }
let version = 0;    // 单调递增版本号，用于多端轮询比对

/* ---------- 读取数据文件 ---------- */
function loadFromDisk() {
  try {
    const obj = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const data = obj && obj.data && typeof obj.data === 'object' ? obj.data : obj;
    state = { savedAt: (obj && obj.savedAt) || 0, data };
    version = (obj && typeof obj.ver === 'number' && obj.ver) || 1;
    console.log(`[data] 已加载 ${DATA_FILE}（版本 ${version}，保存于 ${state.savedAt ? new Date(state.savedAt).toLocaleString() : '未知'}）`);
  } catch (e) {
    state = null;
    version = 0;
    if (e.code !== 'ENOENT') console.error('[data] 读取 data.json 失败：', e.message);
    else console.log('[data] 尚无 data.json，等待首个客户端写入数据');
  }
}

/* ---------- 保存数据文件（旧文件备份 + 原子写入） ---------- */
function saveToDisk(newSavedAt, data) {
  // 旧文件备份
  try {
    if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak');
  } catch (e) { console.error('[data] 备份失败：', e.message); }
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ app: 'task-manager', ver: version, savedAt: newSavedAt, data }, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
  state = { savedAt: newSavedAt, data };
}

/* ---------- HTTP 工具 ---------- */
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, maxMB) {
  const limit = (maxMB || 20) * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ---------- 静态文件 ---------- */
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { return sendJSON(res, 400, { error: 'bad url' }); }

  /* ---- API ---- */
  if (pathname === '/api/data' && req.method === 'GET') {
    if (!state) return sendJSON(res, 200, { app: 'task-manager', ver: version, savedAt: 0, data: null });
    return sendJSON(res, 200, { app: 'task-manager', ver: version, savedAt: state.savedAt, data: state.data });
  }

  if (pathname === '/api/version' && req.method === 'GET') {
    return sendJSON(res, 200, { ver: version, savedAt: state ? state.savedAt : 0 });
  }

  if (pathname === '/api/data' && (req.method === 'POST' || req.method === 'PUT')) {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { return sendJSON(res, 400, { ok: false, error: '请求体不是有效 JSON：' + e.message }); }
    const data = body && body.data && typeof body.data === 'object' ? body.data : body;
    if (!data || typeof data !== 'object' || !Array.isArray(data.tasks)) {
      return sendJSON(res, 400, { ok: false, error: '数据格式不正确（缺少 tasks 数组）' });
    }
    version += 1;
    const savedAt = body.savedAt || Date.now();
    try { saveToDisk(savedAt, data); }
    catch (e) {
      version -= 1;
      return sendJSON(res, 500, { ok: false, error: '写入文件失败：' + e.message });
    }
    return sendJSON(res, 200, { ok: true, ver: version, savedAt });
  }

  /* ---- 静态文件 ---- */
  if (req.method === 'GET') return serveStatic(req, res, pathname);
  res.writeHead(405); res.end('Method Not Allowed');
});

loadFromDisk();
server.listen(PORT, HOST, () => {
  console.log(`[server] 任务管理数据服务已启动: http://${HOST}:${PORT}`);
  console.log(`[server] 数据文件: ${DATA_FILE}`);
});
