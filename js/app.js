/* ============ 全局状态 ============ */
let S = loadData();
let _pendingImport = null;

/* ---------- 筛选等界面状态：按用户独立保存 ----------
   存放在 localStorage（tm.ui.<用户id>），不进入共享数据 S，
   因此服务器多人模式下各账号的筛选条件互不影响。 */
function uiKey() {
  const me = typeof currentUser === 'function' ? currentUser() : null;
  return 'tm.ui.' + (me ? me.id : 'guest');
}
function loadUiState() {
  try { return JSON.parse(localStorage.getItem(uiKey()) || '{}') || {}; } catch (e) { return {}; }
}
let _ui = loadUiState();
function saveUi() { try { localStorage.setItem(uiKey(), JSON.stringify(_ui)); } catch (e) { } }
function reloadUiState() { _ui = loadUiState(); saveUi(); }

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PRIORITY = { high: '高', mid: '中', low: '低' };
const TASK_STATUS = { todo: '待办', doing: '处理中', testing: '测试中', touchan: '待投产', done: '已完成', terminated: '已终止' };
const REQ_STATUS = { todo: '待开发', dev: '开发中', testing: '测试中', done: '已完成', terminated: '已终止' };
const STATUS_COLORS = { todo: '#94a3b8', doing: '#2563eb', testing: '#7c3aed', touchan: '#0d9488', done: '#059669', terminated: '#64748b' };
/* 已归档状态：进入「已归档」菜单，只能查看 */
const isArchived = s => s === 'done' || s === 'terminated';

function persist() {
  // 兼容清理：旧版本把筛选条件存在共享数据里，此处移除，改由各用户本地独立保存
  ['_taskFilter', '_archiveFilter', '_reqFilter', '_faqKw'].forEach(k => { delete S[k]; });
  cleanupNotifies();
  S.savedAt = Date.now();
  saveData(S);
  if (typeof scheduleFileSave === 'function') scheduleFileSave();
  if (typeof scheduleServerSave === 'function') scheduleServerSave();
}

/* ---------- 通知过期清理 ----------
   notifications 只保留最近一个月，超期记录自动删除：
   1) 每次保存数据（persist）前清理，保证数据文件/服务器中不留过期数据；
   2) 应用启动及运行期间每小时定时清理一次（有删除才落盘） */
const NOTIFY_KEEP_DAYS = 30;
function cleanupNotifies() {
  const cutoff = Date.now() - NOTIFY_KEEP_DAYS * 86400e3;
  const before = (S.notifications || []).length;
  S.notifications = (S.notifications || []).filter(n => (n.time || 0) >= cutoff);
  return before - S.notifications.length;
}
function scheduleNotifyCleanup() {
  if (cleanupNotifies() > 0) persist();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._tm);
  t._tm = setTimeout(() => { t.hidden = true; }, 2200);
}

/* ---------- 搜索框中文输入法兼容 ----------
   关键：搜索期间只刷新结果区（renderXxxResults），绝不重建搜索输入框本身，
   否则输入法会话被销毁，中文只能打一个字。组词期间（compositionstart 到
   compositionend 之间）连结果都不刷新，拼音上屏后才应用筛选。 */
let _ime = false;
function imeStart() { _ime = true; }
function kwType(key, el) { if (!_ime) kwApply(key, el); }
function kwApply(key, el) {
  _ime = false;
  const v = el.value;
  if (key === 'task') { _ui.taskFilter = Object.assign({}, _ui.taskFilter, { kw: v }); saveUi(); renderTaskResults(); }
  else if (key === 'archive') { _ui.archiveFilter = Object.assign({}, _ui.archiveFilter, { kw: v }); saveUi(); renderArchiveResults(); }
  else if (key === 'req') { _ui.reqFilter = Object.assign({}, _ui.reqFilter, { kw: v }); saveUi(); renderReqResults(); }
  else if (key === 'faq') { _ui.faqKw = v; saveUi(); renderFaqResults(); }
  else if (key === 'doc') { _ui.docKw = v; saveUi(); renderDocResults(); }
}

/* 批量导入仅超级用户可用：返回是否放行 */
function canImport() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可批量导入'); return false; }
  return true;
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
  return Math.floor(diff / 86400e3) + ' 天前';
}

function addNotify(type, text, opts) {
  // opts.to：定向接收人用户名数组（普通用户只看到定向给自己的，超管可见全部）
  // opts.adminOnly：仅超管可见（无明确处理人时使用）
  S.notifications.unshift({
    id: uid('n'), type, text, time: Date.now(), readBy: [], hiddenBy: [],
    to: opts && Array.isArray(opts.to) ? opts.to.filter(Boolean) : null,
    adminOnly: !!(opts && opts.adminOnly)
  });
  if (S.notifications.length > 50) S.notifications.length = 50;
  persist();
  updateNotifyBadge();
}

/* 事项相关通知：仅通知对应处理人（超管始终可见）；事项无处理人时仅超管可见 */
function notifyTaskAssignees(type, text, t) {
  const to = taskAssignees(t || {});
  addNotify(type, text, to.length ? { to } : { adminOnly: true });
}

/* ---------- 通知已读状态：按用户独立 ---------- */
function isUnreadFor(n) {
  const me = currentUser();
  if (!me) return false;
  if ((n.hiddenBy || []).includes(me.id)) return false; // 已被本人清空
  return !(n.readBy || []).includes(me.id);
}

/* 当前用户可见的通知（清空仅对自己生效；定向通知（to）普通用户仅接收指派给自己的，超管可见全部；adminOnly 仅超管可见） */
function visibleNotifies() {
  const me = currentUser();
  if (!me) return [];
  const admin = typeof isAdmin === 'function' && isAdmin();
  return S.notifications.filter(n => {
    if ((n.hiddenBy || []).includes(me.id)) return false;
    if (n.adminOnly && !admin) return false;
    if (Array.isArray(n.to) && n.to.length && !admin && !n.to.includes(me.username)) return false;
    return true;
  });
}

function updateNotifyBadge() {
  const n = visibleNotifies().filter(isUnreadFor).length;
  const b = $('#nav-notify-badge');
  if (!b) return;
  b.hidden = n === 0;
  b.textContent = n > 99 ? '99+' : n;
}

/* 截止临近检查：每天首次加载时为 2 天内截止的未完成事项生成提醒 */
function checkDueSoon() {
  const key = 'taskmanager.duecheck';
  const today = new Date().toDateString();
  if (localStorage.getItem(key) === today) return;
  localStorage.setItem(key, today);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  S.tasks.forEach(t => {
    if (isArchived(t.status) || !t.due) return;
    const left = Math.ceil((new Date(t.due + 'T00:00:00') - now) / 86400e3);
    if (left >= 0 && left <= 2) {
      const txt = left === 0 ? `提醒：「${t.title}」今天截止，当前状态：${TASK_STATUS[t.status]}`
        : `提醒：「${t.title}」将于 ${left} 天后截止，当前状态：${TASK_STATUS[t.status]}`;
      if (!S.notifications.some(n => n.text === txt && Date.now() - n.time < 86400e3)) {
        notifyTaskAssignees('due', txt, t);
      }
    }
  });
  persist();
}

/* 进度跟踪超期检查：每天首次加载时，超过 5 天没有新增跟踪的未归档事项提醒处理人（每个事项最多提醒一次/轮） */
function checkTrackStale() {
  const now = Date.now();
  const FIVE_DAYS = 5 * 86400e3;
  S.tasks.forEach(t => {
    if (isArchived(t.status)) return;
    // 计划开始时间之后才开始计算 5 天未跟踪提醒
    const start = t.planStart ? new Date(t.planStart + 'T00:00:00').getTime() : 0;
    if (start && now < start) return;
    const last = lastTrackTime(t);
    if (!last || now - Math.max(last, start || 0) < FIVE_DAYS) return;
    // 距上次提醒不足 5 天不重复提醒
    if (t.trackRemindAt && now - t.trackRemindAt < FIVE_DAYS) return;
    t.trackRemindAt = now;
    const assignees = taskAssignees(t);
    const txt = `提醒：事项「${t.title}」已超过 5 天没有更新进度，别忘记持续跟进哦`;
    addNotify('track', txt, { to: assignees.length ? assignees : [] });
  });
  persist();
}
function openModal(title, bodyHtml, footHtml, wide) {
  const modal = $('#modal');
  modal.classList.toggle('wide', !!wide);
  modal.innerHTML = `
    <div class="m-h"><span>${esc(title)}</span><button class="x" onclick="closeModal()">×</button></div>
    <div class="m-b">${bodyHtml}</div>
    ${footHtml ? `<div class="m-f">${footHtml}</div>` : ''}`;
  $('#modal-mask').hidden = false;
}
let _pendingTodos = [];
function closeModal() {
  $('#modal-mask').hidden = true;
  $('#modal').classList.remove('wide');
  _pendingImport = null;
  _pendingRemarks = [];
  _pendingTodos = [];
  _reqPrefill = null;
  _formDraft = null;
}

function fmtDateTime(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ============ 路由 ============ */
const PAGES = {
  tasks: { title: '事项清单', render: renderTasks },
  archive: { title: '已归档', render: renderArchive },
  notify: { title: '通知', render: renderNotify },
  reqs: { title: '需求清单', render: renderReqs },
  docs: { title: '资料文件', render: renderDocs },
  stats: { title: '工作统计', render: renderStats },
  faq: { title: '公告', render: renderFaq },
  forms: { title: '灵活表单', render: renderForms },
  settings: { title: '参数设置', render: renderSettings },
  users: { title: '用户管理', render: renderUsers }
};

function route() {
  const name = (location.hash.replace('#/', '') || 'tasks');
  let key = PAGES[name] ? name : 'tasks';
  if (key === 'users' && typeof isAdmin === 'function' && !isAdmin()) key = 'tasks';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === key));
  $('#page-title').textContent = PAGES[key].title;
  PAGES[key].render();
  updateNotifyBadge();
}

/* ============ 通用：下拉选项 ============ */
function optionSelect(id, list, current, emptyLabel, extraOnchange, disabled) {
  const opts = ['<option value="">' + (emptyLabel || '未选择') + '</option>']
    .concat(list.map(v => `<option value="${esc(v)}" ${current === v ? 'selected' : ''}>${esc(v)}</option>`));
  if (current && !list.includes(current)) {
    opts.push(`<option value="${esc(current)}" selected>${esc(current)}（已失效）</option>`);
  }
  // 未选择时下拉框文字显示红色
  return `<select id="${id}" class="${current ? '' : 'invalid'}" ${disabled ? 'disabled' : ''} onchange="markSelect(this)${extraOnchange ? '; ' + extraOnchange : ''}">${opts.join('')}</select>`;
}

/* 下拉值变化时更新未选红色提示 */
function markSelect(el) {
  el.classList.toggle('invalid', !el.value);
}

/* ============ 页面一：事项清单 ============ */
const TASK_SORT = { todo: -1, doing: 0, testing: 0, touchan: 0 };
const PRIO_SORT = { high: 0, mid: 1, low: 2 };

function filteredTasks() {
  const f = _ui.taskFilter || {};
  let list = S.tasks.filter(t => !isArchived(t.status)); // 已完成/已终止移入「已归档」
  if (f.status) list = list.filter(t => t.status === f.status);
  if (f.assignee) list = list.filter(t => taskAssignees(t).includes(f.assignee));
  if (f.module) list = list.filter(t => t.module === f.module);
  if (f.project) list = list.filter(t => (t.project || '') === f.project);
  if (f.kw) {
    const kw = f.kw.toLowerCase();
    list = list.filter(t => [t.code, t.title, t.desc, t.contact, t.category, t.module, t.project].join(' ').toLowerCase().includes(kw));
  }
  if (f.sortBy) {
    list = sortTasksBy(list, f.sortBy, f.sortDir === 'asc');
  } else {
    // 默认排序：状态（待办→处理中→测试中→待投产）+ 优先级
    list = [...list].sort((a, b) =>
      (TASK_SORT[a.status] - TASK_SORT[b.status]) || (PRIO_SORT[a.priority] - PRIO_SORT[b.priority]));
  }
  return list;
}

/* 排序：最后编辑时间 / 优先级 / 截止时间，支持升序或降序 */
function sortTasksBy(list, sortBy, asc) {
  const dir = asc ? 1 : -1;
  const PW = { high: 3, mid: 2, low: 1 }; // 数值大 = 优先级高：降序时高在前
  const arr = [...list];
  if (sortBy === 'updatedAt') {
    arr.sort((a, b) => dir * ((a.updatedAt || a.createdAt || 0) - (b.updatedAt || b.createdAt || 0)));
  } else if (sortBy === 'priority') {
    arr.sort((a, b) => dir * ((PW[a.priority] || 2) - (PW[b.priority] || 2)));
  } else if (sortBy === 'due') {
    arr.sort((a, b) => dir * String(a.due || '9999-12-31').localeCompare(String(b.due || '9999-12-31')));
  }
  return arr;
}

/* 事项编号：手动新建自动生成 TASK-0001，需求点生成事项沿用需求编号 */
function nextTaskCode() {
  let max = 0;
  (S.tasks || []).forEach(t => {
    const m = String(t.code || '').match(/^TASK-(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10) || 0);
  });
  return 'TASK-' + String(max + 1).padStart(4, '0');
}

function renderTasks() {
  $('#topbar-actions').innerHTML = `
    <button class="btn primary" onclick="taskForm()">＋ 新建事项</button>
    <button class="btn" onclick="exportTasks()">⬇ 导出 CSV</button>
    <button class="btn" onclick="exportTaskTracks()">⬇ 导出跟踪列表</button>
    ${isAdmin() ? `<button class="btn" onclick="document.getElementById('task-file').click()">⬆ 导入 CSV</button>` : ''}
    <input type="file" id="task-file" accept=".csv,text/csv" hidden onchange="onTaskFile(this)"/>`;

  const f = _ui.taskFilter || {};
  const hasFilter = f.status || f.assignee || f.module || f.project || f.kw;

  $('#view').innerHTML = `
    <div class="filters">
      <input id="f-kw" placeholder="🔍 搜索事项 / 联系人…" style="width:220px" value="${esc(f.kw || '')}" oninput="kwType('task',this)" oncompositionstart="imeStart()" oncompositionend="kwApply('task',this)"/>
      <select onchange="setTaskFilter('assignee',this.value)">
        <option value="">全部处理人</option>
        ${memberList().map(m => `<option value="${esc(m)}" ${f.assignee === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setTaskFilter('project',this.value)">
        <option value="">全部项目</option>
        ${(S.options.projects || []).map(m => `<option value="${esc(m)}" ${f.project === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setTaskFilter('module',this.value)">
        <option value="">全部模块</option>
        ${(f.project ? modulesForProject(f.project) : (S.options.modules || [])).map(m => `<option value="${esc(m)}" ${f.module === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setTaskFilter('status',this.value)">
        <option value="">全部状态</option>
        ${Object.entries(TASK_STATUS).filter(([k]) => !isArchived(k)).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <select onchange="setTaskFilter('sortBy',this.value)" title="排序方式">
        <option value="">默认排序</option>
        <option value="updatedAt" ${f.sortBy === 'updatedAt' ? 'selected' : ''}>按最后编辑时间</option>
        <option value="priority" ${f.sortBy === 'priority' ? 'selected' : ''}>按优先级</option>
        <option value="due" ${f.sortBy === 'due' ? 'selected' : ''}>按截止时间</option>
      </select>
      <select onchange="setTaskFilter('sortDir',this.value)" ${f.sortBy ? '' : 'disabled'} title="排序方向">
        <option value="desc" ${(f.sortDir || 'desc') === 'desc' ? 'selected' : ''}>降序</option>
        <option value="asc" ${f.sortDir === 'asc' ? 'selected' : ''}>升序</option>
      </select>
      ${hasFilter ? `<button class="btn sm" onclick="clearTaskFilter()">清空筛选</button>` : ''}
      <span id="task-count" class="muted tiny" style="align-self:center;margin-left:auto"></span>
      ${isAdmin() ? `<button class="btn link sm" onclick="downloadTaskTemplate()" style="align-self:center">下载导入模板</button>` : ''}
    </div>
    <div id="task-results"></div>`;
  renderTaskResults();
}

/* 搜索时只刷新结果区，不重建筛选栏（保证输入法不被打断） */
function renderTaskResults() {
  const box = $('#task-results');
  if (!box) return;
  const f = _ui.taskFilter || {};
  const list = filteredTasks();
  const hasFilter = f.status || f.assignee || f.module || f.project || f.kw;
  const cnt = $('#task-count');
  if (cnt) cnt.textContent = `共 ${list.length} 条`;
  box.innerHTML = `
    <div class="card">
      ${list.length ? `<div class="table-wrap"><table class="task-table">
        <thead><tr>
          <th style="width:92px">编号</th><th>事项</th><th style="width:86px">处理人</th><th style="width:62px">优先级</th>
          <th style="width:92px">问题分类</th><th style="width:104px">功能模块</th><th style="width:104px">计划完成日期</th>
          <th style="width:84px">状态</th><th style="width:118px">操作</th>
        </tr></thead>
        <tbody>${list.map(taskRow).join('')}</tbody>
      </table></div>` : `<div class="empty"><div class="big">📭</div>${hasFilter ? '没有符合条件的事项' : '暂无事项，点击右上角「新建事项」开始'}</div>`}
    </div>`;
}

function taskRow(t) {
  const overdue = !isArchived(t.status) && t.due && new Date(t.due + 'T23:59:59') < new Date();
  const meta = [];
  if (t.contact) meta.push(`<span class="chip">👤 ${esc(t.contact)}</span>`);
  if (t.workload) meta.push(`<span class="chip">⏱ ${esc(t.workload)} 人天</span>`);
  const trackCount = trackEntries(t).length;
  if (trackCount) meta.push(`<span class="chip">💬 ${trackCount} 条跟踪</span>`);
  const todoCount = (t.todos || []).length;
  if (todoCount) meta.push(`<span class="chip">📋 ${todoCount} 条待办</span>`);
  return `<tr>
    <td class="muted" style="font-family:'黑体',SimHei,sans-serif;font-size:12px">${esc(t.code || '—')}</td>
    <td>
      <div class="task-title" style="${t.status === 'done' ? 'text-decoration:line-through;color:var(--muted)' : ''}">${esc(t.title)}</div>
      ${t.desc ? `<div class="muted tiny" style="margin-top:3px">${esc(t.desc)}</div>` : ''}
      ${meta.length ? `<div class="meta-line">${meta.join('')}</div>` : ''}
    </td>
    <td>${taskAssignees(t).length ? taskAssignees(t).map(a => `<span class="tag member">${esc(a)}</span>`).join(' ') : '<span class="muted">未指派</span>'}</td>
    <td><span class="tag p-${t.priority}">${PRIORITY[t.priority] || '中'}</span></td>
    <td>${t.category ? esc(t.category) : '<span class="muted">—</span>'}</td>
    <td>${t.module ? esc(t.module) : '<span class="muted">—</span>'}</td>
    <td style="${overdue ? 'color:var(--red);font-weight:600' : ''}">${t.due || '<span class="muted">—</span>'}${overdue ? ' ⚠' : ''}</td>
    <td>
      ${canChangeTaskStatus(t)
      ? `<select onchange="changeTaskStatus('${t.id}',this.value)" class="mini-select">
        ${Object.entries(TASK_STATUS).map(([k, v]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>`
      : `<span class="tag s-${t.status}">${TASK_STATUS[t.status] || '待办'}</span>`}
    </td>
    <td>
      ${canEditTask(t) ? `<button class="btn sm" onclick="taskForm('${t.id}')">编辑</button>` : `<button class="btn sm" onclick="taskForm('${t.id}',true)">查看</button>`}
      ${canDelTask(t) ? `<button class="btn sm danger" onclick="delTask('${t.id}')">删除</button>` : ''}
    </td>
  </tr>`;
}

/* ---------- 项目-功能模块关联 ----------
   S.options.projectModules = { 项目名: [模块1, 模块2, …] }，参数设置中维护；
   未配置关联的项目，编辑时显示全部功能模块。 */
function modulesForProject(project) {
  const map = (S.options || {}).projectModules || {};
  const list = map[project];
  return Array.isArray(list) && list.length ? list : ((S.options || {}).modules || []);
}

/* 项目下拉变化后，重建功能模块下拉（保留原值；不在关联列表中的原值会显示红色提示） */
function onProjectChange(prefix) {
  const projEl = $('#' + prefix + '-project');
  const sel = $('#' + prefix + '-module');
  if (!projEl || !sel) return;
  markSelect(projEl);
  const cur = sel.value;
  const list = modulesForProject(projEl.value);
  sel.innerHTML = '<option value="">未选择模块</option>'
    + list.map(v => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(v)}</option>`).join('');
  sel.classList.toggle('invalid', !sel.value);
}

function setTaskFilter(k, v) {
  _ui.taskFilter = Object.assign({}, _ui.taskFilter, { [k]: v });
  // 项目-功能模块联动：切换项目后，若已选模块不在该项目的关联模块中则清空
  if (k === 'project' && v) {
    const mods = modulesForProject(v);
    if (_ui.taskFilter.module && !mods.includes(_ui.taskFilter.module)) _ui.taskFilter.module = '';
  }
  saveUi();
  renderTasks();
  if (k === 'kw') {
    const inp = $('#f-kw');
    if (inp) { inp.focus(); inp.setSelectionRange(v.length, v.length); }
  }
}
function clearTaskFilter() { _ui.taskFilter = {}; saveUi(); renderTasks(); }

/* 处理人下拉选项：取用户管理中的用户名（事项/需求编辑弹窗使用） */
function userNames() {
  return (S.users || []).map(u => u.username);
}

/* 处理人筛选名单：用户管理用户名 + 历史事项中已填写的处理人（保证旧数据仍可筛选） */
function memberList() {
  const set = new Set((S.users || []).map(u => u.username));
  S.tasks.forEach(t => taskAssignees(t).forEach(a => set.add(a)));
  return [...set];
}

/* 事项处理人（单选）：统一返回数组便于列表/统计/筛选复用；
   兼容老数据的 assignees 数组，取第一位 */
function taskAssignees(t) {
  const one = String(t.assignee || '').split(/[、,，;；/]/).map(s => s.trim()).filter(Boolean);
  if (one.length) return one.slice(0, 1);
  if (Array.isArray(t.assignees) && t.assignees.length) return t.assignees.slice(0, 1);
  return [];
}

/* 事项权限：普通用户可编辑自己新增或被指派的事项；删除仅限自己新增的事项（超管不受限） */
function canEditTask(t) {
  if (typeof isAdmin === 'function' && isAdmin()) return true;
  const me = (currentUser() || {}).username || '';
  return t.createdBy === me || taskAssignees(t).includes(me);
}
function canDelTask(t) {
  if (typeof isAdmin === 'function' && isAdmin()) return true;
  const me = (currentUser() || {}).username || '';
  return t.createdBy === me;
}
/* 状态变更权限：普通用户只能更改自己处理（被指派）的事项状态；超管不受限 */
function canChangeTaskStatus(t) {
  if (typeof isAdmin === 'function' && isAdmin()) return true;
  const me = (currentUser() || {}).username || '';
  return taskAssignees(t || {}).includes(me);
}

function changeTaskStatus(id, status) {
  const t = S.tasks.find(x => x.id === id);
  if (!t || t.status === status) return;
  if (!canChangeTaskStatus(t)) { toast('只能更改自己处理的事项状态'); renderTaskResults(); return; }
  // 归档状态（已完成/已终止）需弹窗确认
  if (isArchived(status)) { openArchiveConfirm(t, status); return; }
  t.status = status;
  t.updatedAt = Date.now();
  // 更新状态自动记录一条进度跟踪
  t.tracks = t.tracks || [];
  const author = ((currentUser() || {}).username) || '未知用户';
  t.tracks.push({ id: uid('tk'), kind: 'status', text: `状态变更为：${TASK_STATUS[status]}`, author, time: Date.now(), status: TASK_STATUS[status] });
  notifyTaskAssignees('status', `「${t.title}」状态变更为：${TASK_STATUS[status]}`, t);
  persist();
  toast('状态已更新');
  renderTasks();
}

/* ---------- 归档确认 ---------- */
/* 归档前校验：标记「已完成」时除跟踪内容外所有填写框必填；「已终止」仅需填写终止原因 */
function archiveMissingFields(t) {
  const checks = [
    ['事项标题', t.title],
    ['事项描述', t.desc],
    ['处理人', taskAssignees(t).length ? '1' : ''],
    ['功能模块', t.module],
    ['问题分类', t.category],
    ['需求联系人', t.contact],
    ['实际工作量(人天)', t.workload ?? ''],
    ['投产日期', t.launchDate],
    ['计划完成日期', t.due]
  ];
  return checks.filter(([, v]) => v === undefined || v === null || String(v).trim() === '').map(([label]) => label);
}

/* 完成弹窗中可直接补全的字段：label → 输入框定义 */
const ARC_FIX_FIELDS = {
  '事项描述': { id: 'arc-fix-desc', type: 'textarea', placeholder: '请填写事项描述' },
  '功能模块': { id: 'arc-fix-module', type: 'select-module' },
  '问题分类': { id: 'arc-fix-category', type: 'select-category' },
  '需求联系人': { id: 'arc-fix-contact', type: 'input', placeholder: '请填写需求联系人' },
  '实际工作量(人天)': { id: 'arc-fix-workload', type: 'number', placeholder: '如 3 或 1.5' },
  '投产日期': { id: 'arc-fix-launchDate', type: 'date' },
  '计划完成日期': { id: 'arc-fix-due', type: 'date' }
};

function openArchiveConfirm(t, status) {
  if (status === 'done') {
    const missing = archiveMissingFields(t);
    const unfixable = missing.filter(l => !ARC_FIX_FIELDS[l]);
    if (unfixable.length) {
      openModal('无法归档', `
        <p>事项「<b>${esc(t.title)}</b>」还有以下信息未填写，标记为「已完成」前必须补全：</p>
        <p style="margin:10px 0;padding:10px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:var(--red);font-size:14px">${unfixable.map(esc).join('、')}</p>
        <p class="muted tiny">请点击下方「去补全」完善事项信息后再归档。</p>
      `, `
        <button class="btn" onclick="closeModal()">取消</button>
        <button class="btn primary" onclick="closeModal();taskForm('${t.id}')">去补全</button>
      `);
      return;
    }
  }
  // 完成弹窗：需要补全的信息直接显示填写框
  const fixHtml = status === 'done' && archiveMissingFields(t).length ? `
    <div style="margin:12px 0;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px">
      <div style="font-weight:600;font-size:14px;margin-bottom:8px">⚠ 以下信息未填写，补全后才能确认归档</div>
      ${archiveMissingFields(t).map(label => {
    const f = ARC_FIX_FIELDS[label];
    if (!f) return '';
    if (f.type === 'textarea') return `<div class="field"><label>${esc(label)} *</label><textarea id="${f.id}" placeholder="${esc(f.placeholder || '')}" oninput="updateArcOk()"></textarea></div>`;
    if (f.type === 'select-module') return `<div class="field"><label>${esc(label)} *</label><select id="${f.id}" onchange="updateArcOk()"><option value="">请选择…</option>${modulesForProject(t.project).map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}</select></div>`;
    if (f.type === 'select-category') return `<div class="field"><label>${esc(label)} *</label><select id="${f.id}" onchange="updateArcOk()"><option value="">请选择…</option>${(S.options.categories || []).map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div>`;
    return `<div class="field"><label>${esc(label)} *</label><input id="${f.id}" type="${f.type}" step="${f.type === 'number' ? '0.5' : undefined}" placeholder="${esc(f.placeholder || '')}" oninput="updateArcOk()" onchange="updateArcOk()"/></div>`;
  }).join('')}
    </div>` : '';
  const body = status === 'done'
    ? `<p>将把事项「<b>${esc(t.title)}</b>」标记为 <b style="color:var(--green)">已完成</b> 并移入「已归档」。</p>
       ${fixHtml}
       <div style="margin:12px 0">
       ${(archiveCheckList().map((label, i) => `
         <label style="display:flex;align-items:center;gap:8px;margin:10px 0;font-size:14px;cursor:pointer">
           <input type="checkbox" class="arc-ck" id="arc-ck-${i}" style="width:16px;height:16px" onchange="updateArcOk()"/>
           ${esc(label)}
         </label>`).join('') || '<div class="muted tiny">未配置归档勾选项（参数设置中维护）</div>')}
       <div class="muted tiny">至少勾选 ${esc(archiveChecksMin())} 项才能确认归档${archiveCheckList().length ? '；勾选内容将合并为一条「已完成。」跟踪记录' : ''}</div>
       </div>`
    : `<p>将把事项「<b>${esc(t.title)}</b>」标记为 <b style="color:#64748b">已终止</b> 并移入「已归档」。</p>
       <div class="field" style="margin-top:12px"><label>终止原因 *</label>
         <textarea id="arc-reason" placeholder="请填写终止原因（将写入跟踪记录）" oninput="document.getElementById('arc-ok').disabled=!this.value.trim()"></textarea>
       </div>`;
  openModal('归档确认', body, `
    <button class="btn" onclick="closeModal();renderTasks()">取消</button>
    <button class="btn primary" id="arc-ok" disabled onclick="doArchiveConfirm('${t.id}','${status}')">确认归档</button>
  `);
}

/* 归档勾选项配置（参数设置可调整内容与最少勾选数） */
function archiveCheckList() {
  const list = (S.options || {}).archiveChecks;
  return Array.isArray(list) && list.length ? list.filter(x => String(x || '').trim()) : [];
}
function archiveChecksMin() {
  const max = archiveCheckList().length;
  const n = Number((S.options || {}).archiveChecksMin);
  return Math.max(1, Math.min(Number.isFinite(n) ? n : 1, Math.max(max, 1)));
}
function checkedArcLabels() {
  const out = [];
  archiveCheckList().forEach((label, i) => {
    const b = $('#arc-ck-' + i);
    if (b && b.checked) out.push(label);
  });
  return out;
}
function updateArcOk() {
  const ok = $('#arc-ok');
  if (!ok) return;
  // 弹窗中渲染的补全输入框全部填写 + 勾选数达标才启用
  const hasEmptyFix = Object.keys(ARC_FIX_FIELDS).some(key => {
    const el = $('#' + ARC_FIX_FIELDS[key].id);
    return el && String(el.value || '').trim() === '';
  });
  ok.disabled = checkedArcLabels().length < archiveChecksMin() || hasEmptyFix;
}

function doArchiveConfirm(id, status) {
  const t = S.tasks.find(x => x.id === id);
  if (!t) return;
  if (!canChangeTaskStatus(t)) { toast('只能更改自己处理的事项状态'); closeModal(); return; }
  const me = currentUser();
  const author = me ? me.username : '未知用户';
  if (status === 'done') {
    // 应用弹窗内补全的字段
    const fixable = archiveMissingFields(t);
    let fixMissing = null;
    fixable.forEach(label => {
      const f = ARC_FIX_FIELDS[label];
      if (!f) { if (!fixMissing) fixMissing = []; fixMissing.push(label); return; }
      const el = $('#' + f.id);
      const v = el ? String(el.value || '').trim() : '';
      if (!v) { if (!fixMissing) fixMissing = []; fixMissing.push(label); return; }
      if (label === '实际工作量(人天)') t.workload = parseFloat(v) || '';
      else if (label === '功能模块') { t.module = v; if (!S.options.modules.includes(v)) S.options.modules.push(v); }
      else if (label === '问题分类') { t.category = v; if (!S.options.categories.includes(v)) S.options.categories.push(v); }
      else t[label === '事项描述' ? 'desc' : label === '需求联系人' ? 'contact' : label === '投产日期' ? 'launchDate' : 'due'] = v;
    });
    if (fixMissing && fixMissing.length) { toast('请补全：' + fixMissing.join('、')); return; }
    const checkedLabels = checkedArcLabels();
    if (checkedLabels.length < archiveChecksMin()) { toast(`至少勾选 ${archiveChecksMin()} 项才能确认归档`); return; }
    t.tracks = t.tracks || [];
    // 归档只生成一条跟踪记录：「已完成。勾选内容1、勾选内容2」，不再单独记录状态切换
    t.tracks.push({ id: uid('tk'), kind: 'note', text: `已完成。${checkedLabels.join('、')}`, author, time: Date.now() });
  }
  if (status === 'terminated') {
    const reason = $('#arc-reason').value.trim();
    if (!reason) { toast('请填写终止原因'); return; }
    t.tracks = t.tracks || [];
    // 归档只生成一条跟踪记录：「已终止。终止原因：xxx」，不再单独记录状态切换
    t.tracks.push({ id: uid('tk'), kind: 'note', text: `已终止。终止原因：${reason}`, author, time: Date.now() });
  }
  t.status = status;
  t.doneAt = Date.now();
  persist();
  notifyTaskAssignees('status', `「${t.title}」已${status === 'done' ? '完成' : '终止'}，移入已归档`, t);
  closeModal();
  toast(`「${t.title}」已归档`);
  route();
}

/* 跟踪进度备选文本（参数设置中维护），选择后填入输入框 */
function trackPresetList() {
  const list = (S.options || {}).trackPresets;
  return Array.isArray(list) ? list.filter(x => String(x || '').trim()) : [];
}
function applyTrackPreset(v) {
  const inp = $('#tf-track');
  if (inp && v) { inp.value = v; inp.focus(); }
}

/* ---------- 事项进度跟踪 ----------
   t.tracks：[{id, kind:'create'|'status'|'note', text, author, time, status}]
   - create：创建事项自动记录；status：更新状态自动记录；note：用户手动添加（添加后不可删除，超管除外）
   t.remarks：旧版备注，兼容显示为跟踪记录(已注释不再兼容显示) */
function lastTrackTime(t) {
  const times = (t.tracks || []).map(x => x.time); //.concat((t.remarks || []).map(x => x.time), [t.createdAt || 0]);
  return Math.max(0, ...times);
}

/* 供弹窗合并显示：跟踪记录 + 旧版备注 */
function trackEntries(t, pending) {
  const entries = (pending || (t ? (t.tracks || []) : [])).map(x => Object.assign({ kind: 'note' }, x));
  //if (t) (t.remarks || []).forEach(r => entries.push({ id: r.id, kind: 'legacy', text: r.text, author: r.author, time: r.time }));
  return entries.sort((a, b) => (a.time || 0) - (b.time || 0));
}

/* 跟踪记录统一渲染：作者·时间（浅色）+ 内容（正常色），同一行；不显示状态 */
function trackItemsHtml(entries, delBtnFn) {
  if (!entries || !entries.length) return `<div class="muted tiny">暂无跟踪记录</div>`;
  return entries.map(r => {
    const meta = `<span class="track-meta">${fmtDateTime(r.time)} · ${esc(r.author)}</span>`;
    const delBtn = delBtnFn ? delBtnFn(r) : '';
    return `<div class="remark-item">
      <div class="remark-body">
        <div class="remark-text">${meta} ${esc(r.text)}</div>
      </div>
      ${delBtn}
    </div>`;
  }).join('');
}

function renderTrackList(taskId, readonly) {
  const box = $('#remark-list');
  if (!box) return;
  const t = taskId ? S.tasks.find(x => x.id === taskId) : null;
  const entries = t ? trackEntries(t) : _pendingRemarks.map(x => Object.assign({ kind: 'note' }, x));
  const admin = typeof isAdmin === 'function' && isAdmin();
  const me = currentUser();
  box.innerHTML = trackItemsHtml(entries, r => {
    // 旧版备注仅超管可删；其他记录超管或作者本人可删
    if (r.kind === 'legacy') return admin && !readonly
      ? `<button class="btn sm danger remark-del" onclick="delRemark('${taskId || ''}','${r.id}')">删除</button>` : '';
    const mine = r.author === (me ? me.username : '');
    return (admin || mine) && !readonly
      ? `<button class="btn sm danger remark-del" onclick="delTrack('${taskId || ''}','${r.id}')">删除</button>` : '';
  });
}

function addTrack(taskId) {
  const inp = $('#tf-track');
  const text = inp.value.trim();
  if (!text) { toast('请填写跟踪内容'); inp.focus(); return; }
  const me = currentUser();
  const author = me ? me.username : '未知用户';
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.tracks = t.tracks || [];
    t.tracks.push({ id: uid('tk'), kind: 'note', text, author, time: Date.now() });
    t.updatedAt = Date.now();
    persist();
    inp.value = '';
    renderTrackList(taskId);
    toast('跟踪记录已添加');
  } else {
    _pendingRemarks.push({ id: uid('tk'), kind: 'note', text, author, time: Date.now() });
    inp.value = '';
    renderTrackList('');
    toast('跟踪记录已暂存，随事项一起保存');
  }
}

/* 删除跟踪记录：超管可删任意记录；普通用户可删除自己添加的记录 */
function delTrack(taskId, tid) {
  const me = currentUser();
  const admin = typeof isAdmin === 'function' && isAdmin();
  let rec = null;
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (t) rec = (t.tracks || []).find(r => r.id === tid);
  } else {
    rec = _pendingRemarks.find(r => r.id === tid);
  }
  const mine = rec && rec.author === (me ? me.username : '');
  if (!admin && !mine) { toast('只能删除自己添加的跟踪记录'); return; }
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.tracks = (t.tracks || []).filter(r => r.id !== tid);
    persist();
    renderTrackList(taskId);
  } else {
    _pendingRemarks = _pendingRemarks.filter(r => r.id !== tid);
    renderTrackList('');
  }
  toast('跟踪记录已删除');
}

function delRemark(taskId, rid) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('备注仅超级用户可删除'); return; }
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.remarks = (t.remarks || []).filter(r => r.id !== rid);
    persist();
    renderTrackList(taskId);
  } else {
    _pendingRemarks = _pendingRemarks.filter(r => r.id !== rid);
    renderTrackList('');
  }
  toast('备注已删除');
}

/* ---------- 事项待办清单 ----------
   t.todos：[{id, text, author, time}]；勾选后从待办移除并生成一条跟踪记录 */
function todoListFor(taskId) {
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    return t ? (t.todos || []) : [];
  }
  return _pendingTodos;
}
function renderTodoList(taskId, readonly) {
  const box = $('#todo-list');
  if (!box) return;
  const list = todoListFor(taskId);
  box.innerHTML = list.length ? list.map(item => `
    <div class="todo-item">
      <input type="checkbox" id="todo-${esc(item.id)}" ${readonly ? 'disabled' : `onchange="toggleTodo('${taskId || ''}','${item.id}')"`} title="勾选后转为跟踪记录"/>
      <span class="todo-text">${esc(item.text)}</span>
      <span class="todo-meta">${fmtDate(item.time)} · ${esc(item.author)}</span>
      ${readonly ? '' : `<button class="todo-del" title="删除待办" onclick="delTodo('${taskId || ''}','${item.id}')">×</button>`}
    </div>`).join('') : `<div class="muted tiny">暂无待办</div>`;
}
function addTodo(taskId) {
  const inp = $('#tf-todo');
  const text = inp ? inp.value.trim() : '';
  if (!text) { toast('请填写待办内容'); if (inp) inp.focus(); return; }
  const me = currentUser();
  const item = { id: uid('td'), text, author: me ? me.username : '未知用户', time: Date.now() };
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.todos = t.todos || [];
    t.todos.push(item);
    t.updatedAt = Date.now();
    persist();
  } else {
    _pendingTodos.push(item);
  }
  if (inp) inp.value = '';
  renderTodoList(taskId);
  toast('待办已添加');
}
function toggleTodo(taskId, todoId) {
  const list = todoListFor(taskId);
  const idx = list.findIndex(x => x.id === todoId);
  if (idx < 0) return;
  const item = list[idx];
  const me = currentUser();
  const author = me ? me.username : '未知用户';
  const track = { id: uid('tk'), kind: 'note', text: item.text, author, time: Date.now() };
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.todos = (t.todos || []).filter(x => x.id !== todoId);
    t.tracks = t.tracks || [];
    t.tracks.push(track);
    t.updatedAt = Date.now();
    persist();
    renderTodoList(taskId);
    renderTrackList(taskId);
  } else {
    _pendingTodos = _pendingTodos.filter(x => x.id !== todoId);
    _pendingRemarks.push(track);
    renderTodoList('');
    renderTrackList('');
  }
  toast('待办已完成，已转为跟踪记录');
}
function delTodo(taskId, todoId) {
  if (taskId) {
    const t = S.tasks.find(x => x.id === taskId);
    if (!t) return;
    t.todos = (t.todos || []).filter(x => x.id !== todoId);
    persist();
  } else {
    _pendingTodos = _pendingTodos.filter(x => x.id !== todoId);
  }
  renderTodoList(taskId);
  toast('待办已删除');
}

function taskForm(id, forceRo, opts) {
  const t = id ? S.tasks.find(x => x.id === id) : null;
  opts = opts || {};
  // 无编辑权限时以只读方式查看（普通用户可查看其他事项内容）
  const ro = !!forceRo || !!(id && t && !canEditTask(t));
  const p = !id && !ro ? _reqPrefill : null; // 需求点生成事项的预填
  const isAdminUser = typeof isAdmin === 'function' && isAdmin();
  _pendingRemarks = [];
  _pendingTodos = [];
  const me = currentUser();
  const modules = modulesForProject(p ? (p.project || '') : (t?.project || ''));
  // 预填分类为「需求」时，确保下拉中可选
  const categories = p && !(S.options.categories || []).includes('需求')
    ? (S.options.categories || []).concat(['需求']) : (S.options.categories || []);
  const contacts = S.options.contacts || [];
  const projects = S.options.projects || [];
  const curAssignees = t ? taskAssignees(t) : [];
  // 普通用户（非只读）处理人固定为本人
  const meName = me ? me.username : '';
  const lockAssignee = !isAdminUser && !ro;
  // 截止日期默认当前日期 + 7 天（可随时调整）
  // 计划完成日期默认：事项原值 → 需求点计划完成时间 → 当前日期 + 7 天
  const defaultDue = t?.due || (p && p.planEnd) || fmtDate(Date.now() + 7 * 86400e3);
  // 新建事项的计划开始时间默认当天；编辑已有事项时保持原值（含空值），需求生成时优先需求计划开始时间
  const defaultPlanStart = t ? (t.planStart || '') : ((p && p.planStart) || fmtDate(Date.now()));
  openModal(opts.title || (ro ? '查看事项' : (p ? '编辑事项（来自需求点）' : (t ? '编辑事项' : '新建事项'))), `
    <input type="hidden" id="tf-code" value="${esc(t?.code || (p ? p.code : nextTaskCode()))}"/>
    <div class="field"><label>事项标题 *</label><input id="tf-title" value="${esc(p ? p.name : (t?.title || ''))}" placeholder="例如：完成用户中心页面开发"/></div>
    <div class="field"><label>事项描述</label><textarea id="tf-desc" placeholder="补充说明、验收标准等（可选）">${esc(p ? p.desc : (t?.desc || ''))}</textarea></div>
    <div class="row3">
      <div class="field"><label>处理人</label>${lockAssignee
    ? `<select id="tf-assignee" disabled><option value="${esc(meName)}">${esc(meName)}</option></select><div class="muted tiny" style="margin-top:4px">普通用户的事项处理人固定为本人</div>`
    : optionSelect('tf-assignee', userNames(), (p ? (p.assignee || '') : '') || t?.assignee || curAssignees[0] || '', '未指派')}</div>
      <div class="field"><label>项目</label>${optionSelect('tf-project', projects, p ? (p.project || '') : (t?.project || ''), '未选择项目', "onProjectChange('tf')")}</div>
      <div class="field"><label>功能模块</label>${optionSelect('tf-module', modules, p ? p.module : (t?.module || ''), '未选择模块')}</div>
    </div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr">
      <div class="field"><label>问题分类</label>${optionSelect('tf-category', categories, p ? (p.category || '需求') : (t?.category || ''), '未选择分类')}</div>
      <div class="field"><label>需求联系人</label>${optionSelect('tf-contact', contacts, t?.contact || '', '未填写')}</div>
      <div class="field"><label>实际工作量（人天）</label><input id="tf-workload" type="number" min="0" step="0.5" value="${t?.workload ?? ''}" placeholder="如 3 或 1.5"/></div>
    </div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr">
      <div class="field"><label>优先级</label><select id="tf-priority">
        ${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${(p ? p.priority : (t?.priority || 'mid')) === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select></div>
      <div class="field"><label>状态</label><select id="tf-status" ${t && !canChangeTaskStatus(t) ? 'disabled' : ''}>
        ${Object.entries(TASK_STATUS).map(([k, v]) => `<option value="${k}" ${(t?.status || 'todo') === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      ${t && !canChangeTaskStatus(t) ? '<div class="muted tiny" style="margin-top:4px">🔒 非本人处理的事项，状态不可修改</div>' : ''}</div>
      <div class="field"><label>投产日期</label><input id="tf-launch" type="date" class="${t?.launchDate ? '' : 'invalid'}" value="${t?.launchDate || ''}" onchange="this.classList.toggle('invalid', !this.value)"/></div>
    </div>
    <div class="row2" style="grid-template-columns:${opts.archived ? '1fr 1fr 1fr' : '1fr 1fr'}">
      <div class="field"><label>计划开始时间</label><input id="tf-planStart" type="date" value="${esc(defaultPlanStart)}"/></div>
      <div class="field"><label>计划完成日期</label><input id="tf-due" type="date" class="${defaultDue ? '' : 'invalid'}" value="${esc(defaultDue)}" onchange="this.classList.toggle('invalid', !this.value)"/></div>
      ${opts.archived ? `<div class="field"><label>归档时间</label><div style="padding:8px 10px;background:var(--bg,#f6f7f9);border-radius:8px">${t?.doneAt ? fmtDateTime(t.doneAt) : '—'}</div></div>` : ''}
    </div>

    <div class="remark-block">
      <div class="field" style="margin-bottom:0"><label>进度跟踪</label>
        ${ro ? '' : `<div class="add-row" style="margin-bottom:8px;max-width:520px">
          <select id="tf-track-preset" onchange="applyTrackPreset(this.value)"><option value="">选择备选文本…</option>${trackPresetList().map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</select>
          <span class="muted tiny">选中后自动填入下方输入框，也可直接输入</span>
        </div>
        <div class="remark-row">
          <textarea id="tf-track" placeholder="记录当前节点进度、问题定位，或卡在哪..."></textarea>
          <button class="btn primary remark-save" onclick="addTrack('${id || ''}')">添加记录</button>
        </div>`}
      </div>
      <div id="remark-list" style="margin-top:10px"></div>
    </div>

    <div class="remark-block" style="margin-top:14px">
      <div class="field" style="margin-bottom:0"><label>待办清单</label>
        ${ro ? '' : `<div class="remark-row" style="margin-top:8px">
          <input id="tf-todo" placeholder="输入待办内容…"/>
          <button class="btn primary remark-save" onclick="addTodo('${id || ''}')">添加待办</button>
        </div>`}
      </div>
      <div id="todo-list" style="margin-top:10px"></div>
    </div>
  `, ro ? `
    <button class="btn" onclick="closeModal()">关闭</button>
  ` : `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveTask('${id || ''}')">保存事项</button>
  `, true);
  if (ro) document.querySelectorAll('.m-b input, .m-b select, .m-b textarea').forEach(el => { el.disabled = true; });
  renderTrackList(id || '', ro);
  renderTodoList(id || '', ro);
  if (!ro) $('#tf-title').focus();
}

function saveTask(id) {
  const title = $('#tf-title').value.trim();
  if (!title) { toast('请填写事项标题'); $('#tf-title').focus(); return; }
  const fromReq = !!_reqPrefill; // 来自需求点生成事项（保存后跳回需求清单）
  const workloadRaw = $('#tf-workload').value.trim();
  const workload = workloadRaw === '' ? '' : (parseFloat(workloadRaw) || '');
  const data = {
    code: $('#tf-code') ? $('#tf-code').value.trim() : '',
    title,
    desc: $('#tf-desc').value.trim(),
    assignee: $('#tf-assignee') ? $('#tf-assignee').value : '',
    project: $('#tf-project') ? $('#tf-project').value : '',
    module: $('#tf-module') ? $('#tf-module').value : '',
    category: $('#tf-category') ? $('#tf-category').value : '',
    contact: $('#tf-contact') ? $('#tf-contact').value.trim() : '',
    workload,
    priority: $('#tf-priority').value,
    status: $('#tf-status').value,
    launchDate: $('#tf-launch') ? $('#tf-launch').value : '',
    planStart: $('#tf-planStart') ? $('#tf-planStart').value : '',
    due: $('#tf-due') ? $('#tf-due').value : ''
  };
  if (!data.code) data.code = nextTaskCode();
  // 必须指定处理人才可保存事项
  if (!data.assignee) { toast('请指定处理人后再保存事项'); return; }
  // 普通用户的事项处理人固定为本人
  const meCur = currentUser();
  const adminCur = typeof isAdmin === 'function' && isAdmin();
  if (!adminCur && meCur) data.assignee = meCur.username;
  // 普通用户不能更改他人处理事项的状态：保存时保持原状态
  if (id && !adminCur) {
    const cur = S.tasks.find(x => x.id === id);
    if (cur && !canChangeTaskStatus(cur)) data.status = cur.status;
  }
  const me = currentUser();
  const author = me ? me.username : '未知用户';
  // 若跟踪记录框里还有未单独添加的草稿，随事项一起保存
  const draftText = $('#tf-track') ? $('#tf-track').value.trim() : '';
  const draft = draftText ? [{ id: uid('tk'), kind: 'note', text: draftText, author, time: Date.now() }] : [];

  // 归档状态（已完成/已终止）：先按原状态保存其他字段，再弹归档确认
  const targetStatus = data.status;
  if (isArchived(targetStatus)) {
    data.status = id ? (S.tasks.find(x => x.id === id)?.status || 'todo') : 'todo';
  }

  if (id) {
    const t = S.tasks.find(x => x.id === id);
    const oldAssignees = taskAssignees(t);
    const oldStatus = t.status;
    Object.assign(t, data);
    delete t.assignees;
    t.updatedAt = Date.now();
    t.tracks = (t.tracks || []).concat(draft);
    if (data.status !== oldStatus && !isArchived(data.status)) {
      t.tracks = t.tracks || [];
      t.tracks.push({ id: uid('tk'), kind: 'status', text: `状态变更为：${TASK_STATUS[data.status]}`, author, time: Date.now(), status: TASK_STATUS[data.status] });
    }
    // 归档状态（已完成/已终止）都保留归档时间：仅非归档状态才清空
    if (isArchived(data.status) && !t.doneAt) t.doneAt = Date.now();
    if (!isArchived(data.status)) t.doneAt = null;
    if (data.assignee && data.assignee !== (oldAssignees[0] || '')) {
      addNotify('assign', `「${t.title}」处理人已调整为：${data.assignee}`, { to: [data.assignee] });
    }
    toast('事项已更新');
  } else {
    const newTask = Object.assign({
      id: uid('t'),
      createdBy: author,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      doneAt: data.status === 'done' ? Date.now() : null,
      remarks: [],
      // 创建事项先记录一条进度跟踪；弹窗中暂存的跟踪记录随事项保存
      tracks: [{ id: uid('tk'), kind: 'create', text: '创建事项', author, time: Date.now() }]
        .concat(_pendingRemarks.map(x => Object.assign({ kind: 'note' }, x)))
        .concat(draft),
      todos: _pendingTodos.map(x => Object.assign({}, x))
    }, data);
    S.tasks.unshift(newTask);
    // 需求点生成事项的通知由 applyReqPrefill 统一发送（仅一条、定向给被指派人），避免重复
    if (!_reqPrefill) addNotify('assign', `新事项「${title}」已指派给 ${data.assignee}`, { to: data.assignee ? [data.assignee] : [] });
    toast('事项已创建');
  }
  // 新填的分类自动收录进参数设置
  if (data.category && !(S.options.categories || []).includes(data.category)) S.options.categories.push(data.category);
  // 来自需求点生成：写入关联并发通知
  if (_reqPrefill) applyReqPrefill(id ? id : S.tasks[0].id);
  _pendingRemarks = [];
  _pendingTodos = [];
  persist();
  const savedId = id || S.tasks[0].id;
  const savedTask = S.tasks.find(x => x.id === savedId);
  if (isArchived(targetStatus) && savedTask && canChangeTaskStatus(savedTask)) {
    renderTasks();
    openArchiveConfirm(savedTask, targetStatus);
    return;
  }
  closeModal();
  if (fromReq) { location.hash = '#/reqs'; return; } // 生成事项后跳回需求清单
  renderTasks();
}

function delTask(id) {
  const t = S.tasks.find(x => x.id === id);
  if (!t) return;
  if (isArchived(t.status) && !(typeof isAdmin === 'function' && isAdmin())) {
    toast('已归档事项仅超级用户可删除'); return;
  }
  // 普通用户只能删除自己新增的事项
  if (!canDelTask(t)) { toast('只能删除自己新增的事项'); return; }
  openModal('删除事项', `<p>确定删除事项「<b>${esc(t.title)}</b>」吗？此操作不可恢复。</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelTask('${id}')">确认删除</button>`);
}
function doDelTask(id) {
  S.tasks = S.tasks.filter(t => t.id !== id);
  persist(); closeModal(); toast('已删除');
  location.hash === '#/archive' ? renderArchive() : renderTasks();
}

/* ============ 页面：已归档 ============ */
function archivedTasks() {
  return S.tasks.filter(t => isArchived(t.status))
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
}

function renderArchive() {
  const admin = typeof isAdmin === 'function' && isAdmin();
  S._arcSel = (S._arcSel || []).filter(id => S.tasks.some(t => t.id === id && isArchived(t.status)));
  $('#topbar-actions').innerHTML = `
    ${admin && S._arcSel.length ? `<button class="btn danger" onclick="delArcSelected()">🗑 删除选中（${S._arcSel.length}）</button>` : ''}
    <button class="btn" onclick="exportArchive()">⬇ 导出 CSV</button>
    <button class="btn" onclick="exportArchiveTracks()">⬇ 导出跟踪列表</button>`;
  const f = _ui.archiveFilter || {};
  const hasFilter = f.kw || f.project || f.module || f.assignee;
  $('#view').innerHTML = `
    <div class="filters">
      <input id="a-kw" placeholder="🔍 搜索事项 / 处理人 / 模块…" style="width:220px" value="${esc(f.kw || '')}" oninput="kwType('archive',this)" oncompositionstart="imeStart()" oncompositionend="kwApply('archive',this)"/>
      <select onchange="setArchiveFilter('project',this.value)">
        <option value="">全部项目</option>
        ${(S.options.projects || []).map(m => `<option value="${esc(m)}" ${f.project === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setArchiveFilter('module',this.value)">
        <option value="">全部模块</option>
        ${(f.project ? modulesForProject(f.project) : (S.options.modules || [])).map(m => `<option value="${esc(m)}" ${f.module === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setArchiveFilter('assignee',this.value)">
        <option value="">全部处理人</option>
        ${memberList().map(m => `<option value="${esc(m)}" ${f.assignee === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      ${hasFilter ? `<button class="btn sm" onclick="clearArchiveFilter()">清空筛选</button>` : ''}
      <span id="archive-count" class="muted tiny" style="align-self:center;margin-left:auto"></span>
    </div>
    <div id="archive-results"></div>`;
  renderArchiveResults();
}

function renderArchiveResults() {
  const box = $('#archive-results');
  if (!box) return;
  const f = _ui.archiveFilter || {};
  const admin = typeof isAdmin === 'function' && isAdmin();
  let list = archivedTasks();
  if (f.project) list = list.filter(t => (t.project || '') === f.project);
  if (f.module) list = list.filter(t => t.module === f.module);
  if (f.assignee) list = list.filter(t => taskAssignees(t).includes(f.assignee));
  if (f.kw) {
    const kw = f.kw.toLowerCase();
    list = list.filter(t => [t.code, t.title, t.desc, taskAssignees(t).join(' '), t.contact, t.category, t.module].join(' ').toLowerCase().includes(kw));
  }
  const hasFilter = f.kw || f.project || f.module || f.assignee;
  const cnt = $('#archive-count');
  if (cnt) cnt.textContent = `共 ${list.length} 条`;
  box.innerHTML = `
    <div class="card">
      ${list.length ? `<div class="table-wrap"><table class="task-table">
        <thead><tr>
          ${admin ? `<th style="width:34px"><input type="checkbox" class="row-check" ${list.length && list.every(t => S._arcSel.includes(t.id)) ? 'checked' : ''} onchange="toggleArcSelAll(this.checked)" title="全选 / 取消全选"/></th>` : ''}
          <th style="width:92px">编号</th><th>事项</th><th style="width:86px">处理人</th><th style="width:62px">优先级</th>
          <th style="width:92px">问题分类</th><th style="width:104px">功能模块</th><th style="width:104px">计划完成日期</th>
          <th style="width:84px">状态</th><th style="width:118px">操作</th>
        </tr></thead>
        <tbody>${list.map(t => archiveRow(t, admin)).join('')}</tbody>
      </table></div>` : `<div class="empty"><div class="big">🗄️</div>${hasFilter ? '没有符合条件的归档事项' : '暂无归档事项'}</div>`}
    </div>`;
}

function clearArchiveFilter() { _ui.archiveFilter = {}; saveUi(); renderArchive(); }

function setArchiveFilter(k, v) {
  _ui.archiveFilter = Object.assign({}, _ui.archiveFilter, { [k]: v });
  // 项目-功能模块联动：切换项目后，若已选模块不在该项目的关联模块中则清空
  if (k === 'project' && v) {
    const mods = modulesForProject(v);
    if (_ui.archiveFilter.module && !mods.includes(_ui.archiveFilter.module)) _ui.archiveFilter.module = '';
  }
  saveUi();
  renderArchive();
  const inp = $('#a-kw');
  if (inp) { inp.focus(); inp.setSelectionRange(v.length, v.length); }
}

function archiveRow(t, admin) {
  const meta = [];
  if (t.contact) meta.push(`<span class="chip">👤 ${esc(t.contact)}</span>`);
  if (t.workload) meta.push(`<span class="chip">⏱ ${esc(t.workload)} 人天</span>`);
  const trackCount = trackEntries(t).length;
  if (trackCount) meta.push(`<span class="chip">💬 ${trackCount} 条跟踪</span>`);
  const todoCount = (t.todos || []).length;
  if (todoCount) meta.push(`<span class="chip">📋 ${todoCount} 条待办</span>`);
  if (t.doneAt) meta.push(`<span class="chip">🗄 ${fmtDateTime(t.doneAt)} 归档</span>`);
  admin = admin ?? (typeof isAdmin === 'function' && isAdmin());
  return `<tr>
    ${admin ? `<td><input type="checkbox" class="row-check" ${(S._arcSel || []).includes(t.id) ? 'checked' : ''} onchange="toggleArcSel('${t.id}',this.checked)"/></td>` : ''}
    <td class="muted" style="font-family:'黑体',SimHei,sans-serif;font-size:12px">${esc(t.code || '—')}</td>
    <td>
      <div class="task-title">${esc(t.title)}</div>
      ${t.desc ? `<div class="muted tiny" style="margin-top:3px">${esc(t.desc)}</div>` : ''}
      ${meta.length ? `<div class="meta-line">${meta.join('')}</div>` : ''}
    </td>
    <td>${taskAssignees(t).length ? taskAssignees(t).map(a => `<span class="tag member">${esc(a)}</span>`).join(' ') : '<span class="muted">未指派</span>'}</td>
    <td><span class="tag p-${t.priority}">${PRIORITY[t.priority] || '中'}</span></td>
    <td>${t.category ? esc(t.category) : '<span class="muted">—</span>'}</td>
    <td>${t.module ? esc(t.module) : '<span class="muted">—</span>'}</td>
    <td>${t.due || '<span class="muted">—</span>'}</td>
    <td><span class="tag ${t.status === 'done' ? 'st-done' : 'st-terminated'}">${TASK_STATUS[t.status]}</span></td>
    <td><button class="btn sm" onclick="viewArchived('${t.id}')">查看</button>
        ${admin ? `<button class="btn sm danger" onclick="delTask('${t.id}')">删除</button>` : ''}</td>
  </tr>`;
}

/* 归档事项导出：字段与事项清单导出一致 */
function exportArchive() {
  const f = _ui.archiveFilter || {};
  let list = archivedTasks();
  if (f.kw) {
    const kw = f.kw.toLowerCase();
    list = list.filter(t => [t.code, t.title, t.desc, taskAssignees(t).join(' '), t.contact, t.category, t.module].join(' ').toLowerCase().includes(kw));
  }
  if (!list.length) { toast('当前没有可导出的归档事项'); return; }
  const rows = list.map(t => [
    t.code || '', t.title, t.desc || '', taskAssignees(t).join('、'), t.module || '', t.project || '', t.category || '', t.contact || '',
    t.workload ?? '', PRIORITY[t.priority] || '中', TASK_STATUS[t.status] || '待办',
    t.launchDate || '', t.planStart || '', t.due || '', formatRemarks(t)
  ]);
  downloadCSV(`已归档事项_${fmtDate(Date.now())}.csv`, toCSV(TASK_CSV_HEAD, rows));
  toast(`已导出 ${list.length} 条归档事项`);
}

/* ---------- 归档事项批量删除（超管） ---------- */
function toggleArcSel(id, checked) {
  S._arcSel = S._arcSel || [];
  S._arcSel = checked ? [...new Set(S._arcSel.concat(id))] : S._arcSel.filter(x => x !== id);
  renderArchive();
}
function toggleArcSelAll(checked) {
  S._arcSel = checked ? archivedTasks().map(t => t.id) : [];
  renderArchive();
}
function delArcSelected() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可批量删除'); return; }
  const ids = S._arcSel || [];
  if (!ids.length) { toast('请先勾选要删除的归档事项'); return; }
  const titles = S.tasks.filter(t => ids.includes(t.id)).map(t => esc(t.title));
  openModal('批量删除归档事项', `
    <p>确定删除选中的 <b style="color:var(--red)">${ids.length}</b> 条归档事项吗？此操作不可恢复。</p>
    <div class="muted tiny" style="max-height:120px;overflow:auto;margin-top:8px">${titles.join('<br>')}</div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelArcSelected()">确认删除</button>`);
}
function doDelArcSelected() {
  const ids = S._arcSel || [];
  S.tasks = S.tasks.filter(t => !ids.includes(t.id));
  S._arcSel = [];
  persist(); closeModal(); toast(`已删除 ${ids.length} 条归档事项`); renderArchive();
}

/* 归档事项只读查看：与事项清单详情结构完全一致（复用事项弹窗），仅额外显示归档时间且不可编辑 */
function viewArchived(id) {
  const t = S.tasks.find(x => x.id === id);
  if (!t) return;
  taskForm(id, true, { title: '事项详情（已归档 · 只读）', archived: true });
}

/* ============ 事项：CSV 导出 ============ */
const TASK_CSV_HEAD = ['编号', '事项标题', '事项描述', '处理人', '功能模块', '项目', '问题分类', '需求联系人', '实际工作量(人天)', '优先级', '状态', '投产日期', '计划开始日期', '计划完成日期', '跟踪记录'];

/* 跟踪记录（含旧版备注）导出到同一单元格，多条以分号分隔，格式与原来的备注一致 */
function formatRemarks(t) {
  return trackEntries(t).map(r => `${fmtDateTime(r.time)} ${r.author || ''}：${r.text}`).join('；');
}

function exportTasks() {
  const list = filteredTasks();
  if (!list.length) { toast('当前没有可导出的事项'); return; }
  const rows = list.map(t => [
    t.code || '', t.title, t.desc || '', taskAssignees(t).join('、'), t.module || '', t.project || '', t.category || '', t.contact || '',
    t.workload ?? '', PRIORITY[t.priority] || '中', TASK_STATUS[t.status] || '待办',
    t.launchDate || '', t.planStart || '', t.due || '', formatRemarks(t)
  ]);
  downloadCSV(`事项清单_${fmtDate(Date.now())}.csv`, toCSV(TASK_CSV_HEAD, rows));
  toast(`已导出 ${list.length} 条事项`);
}

/* 跟踪列表：每条进度跟踪记录一行 */
const TRACK_CSV_HEAD = ['编号', '事项标题', '处理人', '状态', '进度跟踪时间', '进度跟踪人', '进度跟踪内容'];
function exportTrackList(list, filename) {
  const rows = [];
  list.forEach(t => {
    trackEntries(t).forEach(r => rows.push([
      t.code || '', t.title, taskAssignees(t).join('、'), TASK_STATUS[t.status] || '',
      fmtDateTime(r.time), r.author || '', r.text
    ]));
  });
  if (!rows.length) { toast('当前没有可导出的跟踪记录'); return; }
  downloadCSV(filename, toCSV(TRACK_CSV_HEAD, rows));
  toast(`已导出 ${rows.length} 条跟踪记录`);
}
function exportTaskTracks() {
  exportTrackList(filteredTasks(), `事项跟踪列表_${fmtDate(Date.now())}.csv`);
}
function exportArchiveTracks() {
  const f = _ui.archiveFilter || {};
  let list = archivedTasks();
  if (f.project) list = list.filter(t => (t.project || '') === f.project);
  if (f.module) list = list.filter(t => t.module === f.module);
  if (f.assignee) list = list.filter(t => taskAssignees(t).includes(f.assignee));
  if (f.kw) {
    const kw = f.kw.toLowerCase();
    list = list.filter(t => [t.code, t.title, t.desc, taskAssignees(t).join(' '), t.contact, t.category, t.module].join(' ').toLowerCase().includes(kw));
  }
  exportTrackList(list, `已归档跟踪列表_${fmtDate(Date.now())}.csv`);
}

/* ============ 导入模板下载 ============ */
function downloadTaskTemplate() {
  const day = 86400e3;
  const sample = ['TASK-0001', '示例：登录页改版', '补充说明/验收标准', '张伟', '用户中心', '项目A', '功能缺陷', '李娜',
    '3', '高', '待办', fmtDate(Date.now() + 7 * day), fmtDate(Date.now() + 7 * day), fmtDate(Date.now() + 14 * day),
    `${fmtDate(Date.now())} 10:00 admin：创建事项；${fmtDate(Date.now())} 11:30 张伟：进度正常推进中`];
  downloadCSV('事项导入模板.csv', toCSV(TASK_CSV_HEAD, [sample]));
  toast('模板已下载，按表头填写后导入即可');
}

function downloadReqTemplate() {
  downloadCSV('需求点导入模板.csv', toCSV(REQ_CSV_HEAD,
    [['REQ-101', '示例：消息推送', '补充说明', '用户中心', '项目A', '高', '3', '50', '待开发']]));
  toast('模板已下载，按表头填写后导入即可');
}

/* ============ 事项：CSV 导入 ============ */
const TASK_HEAD_ALIAS = {
  code: ['编号', '事项编号', '事项号', '任务编号', '任务号', 'code'],
  title: ['事项标题', '标题', '事项', '事项名称', '任务标题', '任务', '任务名称', 'title'],
  desc: ['事项描述', '描述', '说明', '任务描述', 'desc', 'description'],
  assignee: ['处理人', '责任人', '负责人', '指派人', 'assignee', 'owner'],
  module: ['功能模块', '模块', '所属模块', 'module'],
  category: ['问题分类', '分类', '问题类型', 'category'],
  contact: ['需求联系人', '联系人', '提出人', 'contact'],
  workload: ['实际工作量(人天)', '实际工作量（人天）', '实际工作量', '工作量(人天)', '工作量（人天）', '工作量', '工时', 'workload'],
  project: ['项目', '所属项目', '项目名称', 'project'],
  priority: ['优先级', 'priority'],
  launchDate: ['投产日期', '上线日期', 'launchdate', 'launch_date'],
  planStart: ['计划开始日期', '计划开始时间', '计划开始', 'planStart'],
  due: ['计划完成日期', '截止日期', '截止时间', '完成期限', 'due', 'deadline'],
  status: ['状态', '事项状态', '任务状态', 'status'],
  remarks: ['跟踪记录', '备注', 'remark', 'remarks']
};

/* 备注单元格解析：兼容导出格式「2026-01-01 10:00 填写人：内容」，多条用分号分隔 */
function parseRemarkCell(v) {
  const raw = String(v || '').trim();
  if (!raw) return [];
  return raw.split(/；|;/).map(s => s.trim()).filter(Boolean).map(s => {
    const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2})?\s*(.*?)：([\s\S]*)$/);
    if (m && m[4]) {
      return { id: uid('rk'), text: m[4].trim() || s, author: m[3] || '导入', time: new Date(`${m[1]}T${m[2]}:00`).getTime() || Date.now() };
    }
    return { id: uid('rk'), text: s, author: '导入', time: Date.now() };
  });
}

function pick(obj, field) {
  const aliases = TASK_HEAD_ALIAS[field] || [];
  const keys = Object.keys(obj);
  for (const alias of aliases) {
    const hit = keys.find(k => k.toLowerCase() === alias.toLowerCase());
    if (hit !== undefined && obj[hit] !== '') return obj[hit];
  }
  return '';
}

function parsePriority(v) {
  v = String(v || '').trim();
  if (/高|紧急|highest|high|p0|p1/i.test(v)) return 'high';
  if (/低|low|p3|p4/i.test(v)) return 'low';
  if (/中|normal|medium|mid|p2/i.test(v)) return 'mid';
  return 'mid';
}
function parseTaskStatus(v) {
  v = String(v || '').trim();
  if (/终止|取消|terminated|abandon/i.test(v)) return 'terminated';
  if (/完成|done|closed|已结/i.test(v)) return 'done';
  if (/待投|投产|release/i.test(v)) return 'touchan';
  if (/测试|test|qa/i.test(v)) return 'testing';
  if (/进行|doing|progress|处理中/i.test(v)) return 'doing';
  return 'todo';
}

function parseWorkload(v) {
  const n = parseFloat(String(v || '').trim());
  return isNaN(n) || n < 0 ? '' : n;
}

function onTaskFile(input) {
  if (!canImport()) { input.value = ''; return; }
  const file = input.files && input.files[0];
  if (!file) return;
  readFileText(file, text => {
    input.value = '';
    const rows = parseCSV(text);
    if (rows.length < 2) { toast('CSV 内容为空或缺少表头行'); return; }
    const objs = csvToObjects(rows);
    const items = [], skipped = [];
    objs.forEach((o, i) => {
      const title = pick(o, 'title').trim();
      if (!title) { skipped.push(`第 ${i + 2} 行：缺少事项标题`); return; }
      const st = parseTaskStatus(pick(o, 'status'));
      items.push({
        id: uid('t'),
        code: pick(o, 'code').trim() || nextTaskCode(),
        title,
        desc: pick(o, 'desc').trim(),
        assignee: (String(pick(o, 'assignee')).split(/[、,，;；/]/).map(s => s.trim()).filter(Boolean)[0]) || '',
        project: pick(o, 'project').trim(),
        module: pick(o, 'module').trim(),
        category: pick(o, 'category').trim(),
        contact: pick(o, 'contact').trim(),
        workload: parseWorkload(pick(o, 'workload')),
        priority: parsePriority(pick(o, 'priority')),
        launchDate: normDate(pick(o, 'launchDate')),
        planStart: normDate(pick(o, 'planStart')),
        due: normDate(pick(o, 'due')),
        status: st,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        doneAt: isArchived(st) ? Date.now() : null,
        remarks: parseRemarkCell(pick(o, 'remarks'))
      });
    });
    if (!items.length) { toast('未识别到有效数据，请检查表头是否为「事项标题」等列名'); return; }
    _pendingImport = { kind: 'tasks', items };
    showImportPreview('导入事项', items, [
      ['code', '编号'],
      ['title', '事项标题'],
      ['assignee', '处理人', v => Array.isArray(v) ? (v.join('、') || '—') : (v || '—')],
      ['module', '功能模块'],
      ['category', '问题分类'],
      ['workload', '实际工作量(人天)'],
      ['priority', '优先级', v => PRIORITY[v] || '中'],
      ['status', '状态', v => TASK_STATUS[v] || '待办'],
      ['planStart', '计划开始日期'],
      ['due', '计划完成日期'],
      ['remarks', '跟踪记录', v => (Array.isArray(v) ? v.map(r => r.text).join('；') : v) || '—']
    ], skipped);
  });
}

/* 通用导入预览：cols = [[字段, 表头, 格式化函数?], ...] */
function showImportPreview(title, items, cols, skipped) {
  const cell = (o, k, f) => esc(f ? f(o[k], o) : (o[k] || '—'));
  const preview = items.slice(0, 5).map((o, i) => `<tr>
    <td class="muted">${i + 1}</td>
    ${cols.map(([k, , f]) => `<td>${cell(o, k, f)}</td>`).join('')}
  </tr>`).join('');
  openModal(title, `
    <div>解析到 <b style="color:var(--primary);font-size:16px">${items.length}</b> 条有效数据${skipped.length ? `，跳过 ${skipped.length} 条` : ''}。
      <div class="muted tiny" style="margin-top:4px">以下为前 5 条预览，确认后将追加到现有数据中。</div>
    </div>
    <div class="table-wrap" style="border:1px solid var(--line);border-radius:8px">
      <table style="font-size:12px">
        <thead><tr><th style="width:34px">#</th>${cols.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead>
        <tbody>${preview}</tbody>
      </table>
    </div>
    ${skipped.length ? `<div class="muted tiny" style="max-height:80px;overflow:auto">跳过原因：<br>${skipped.slice(0, 8).map(esc).join('<br>')}${skipped.length > 8 ? '<br>…' : ''}</div>` : ''}
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="confirmImport()">确认导入</button>
  `);
}

function confirmImport() {
  const p = _pendingImport;
  if (!p) { closeModal(); return; }
  if (p.kind === 'tasks') {
    p.items.forEach(t => {
      S.tasks.unshift(Object.assign({ createdBy: (currentUser() || {}).username || '' }, t));
      if (t.module && !S.options.modules.includes(t.module)) S.options.modules.push(t.module);
      if (t.project && !(S.options.projects || []).includes(t.project)) (S.options.projects = S.options.projects || []).push(t.project);
      if (t.category && !S.options.categories.includes(t.category)) S.options.categories.push(t.category);
    });
    persist();
    addNotify('status', `已从 CSV 导入 ${p.items.length} 条事项`, { adminOnly: true });
    closeModal();
    toast(`成功导入 ${p.items.length} 条事项`);
    route();
  } else if (p.kind === 'faqs') {
    let added = 0, updated = 0;
    p.items.forEach(f => {
      if (f._update) {
        const exist = S.faqs.find(x => x.id === f.id);
        if (exist) { exist.a = f.a; exist.updatedAt = Date.now(); updated++; }
      } else {
        S.faqs.unshift({ id: f.id, q: f.q, a: f.a, updatedAt: Date.now() });
        added++;
      }
    });
    persist();
    closeModal();
    toast(`导入完成：新增 ${added} 条，更新 ${updated} 条`);
    route();
  } else if (p.kind === 'formRecords') {
    const f = (S.forms || []).find(x => x.id === p.formId);
    if (!f || f.status === 'closed') { closeModal(); toast('表单不存在或已关闭，导入取消'); return; }
    const me = (currentUser() || {}).username || '';
    p.items.forEach(it => f.records.push({ id: uid('fr'), values: it.values, createdBy: me, createdAt: Date.now(), updatedAt: Date.now() }));
    persist();
    closeModal();
    toast(`成功导入 ${p.items.length} 条记录`);
    renderFormDetail(p.formId);
  } else {
    p.items.forEach(r => {
      S.requirements.push(r);
      if (r.module && !S.options.modules.includes(r.module)) S.options.modules.push(r.module);
      if (r.project && !(S.options.projects || []).includes(r.project)) (S.options.projects = S.options.projects || []).push(r.project);
      // 导入需求点时自动形成项目-功能模块关联写入参数设置
      if (r.project && r.module) linkProjectModule(r.project, r.module);
    });
    persist();
    closeModal();
    toast(`成功导入 ${p.items.length} 个需求点`);
    route();
  }
}

/* ============ 页面二：通知 ============ */
function renderNotify() {
  const me = currentUser();
  const list = visibleNotifies();
  const anyUnread = me && list.some(isUnreadFor);
  $('#topbar-actions').innerHTML = list.length
    ? `${anyUnread ? `<button class="btn" onclick="readAll()">全部已读</button>` : ''}<button class="btn" onclick="clearNotify()">清空通知</button>` : '';
  const icon = { assign: '👤', status: '🔄', due: '⏰', faq: '📢' };
  $('#view').innerHTML = `<div class="card">` + (list.length
    ? list.map(n => {
      const unread = isUnreadFor(n);
      return `
      <div class="noti ${unread ? 'unread' : 'read'}">
        <div class="dot"></div>
        <div class="ico">${icon[n.type] || '🔔'}</div>
        <div class="txt">
          <div>${esc(n.text)}</div>
          <div class="time">${timeAgo(n.time)}${unread ? ' · <span style="color:var(--primary)">未读</span>' : ''}</div>
        </div>
        ${unread ? `<button class="btn link sm" onclick="readOne('${n.id}')">已读</button>` : ''}
      </div>`;
    }).join('')
    : `<div class="empty"><div class="big">🔔</div>暂无通知</div>`) + `</div>`;
  updateNotifyBadge();
}

function readOne(id) {
  const me = currentUser();
  const n = S.notifications.find(x => x.id === id);
  if (n && me && !(n.readBy || []).includes(me.id)) {
    n.readBy = n.readBy || [];
    n.readBy.push(me.id);
    persist(); renderNotify();
  }
}
function readAll() {
  const me = currentUser();
  if (!me) return;
  visibleNotifies().forEach(n => {
    n.readBy = n.readBy || [];
    if (!n.readBy.includes(me.id)) n.readBy.push(me.id);
  });
  persist(); renderNotify(); toast('已全部标记为已读（仅当前账号）');
}
function clearNotify() {
  const me = currentUser();
  if (!me) return;
  // 清空仅对当前用户生效：把通知标记为本人隐藏，其他用户仍可见
  S.notifications.forEach(n => {
    n.hiddenBy = n.hiddenBy || [];
    if (!n.hiddenBy.includes(me.id)) n.hiddenBy.push(me.id);
  });
  persist(); renderNotify(); toast('通知已清空（仅当前账号）');
}

/* ============ 页面三：需求清单（按项目分目录） ============ */
let _reqViewProject = null; // null=项目目录页；''=未分配项目目录；其他值=项目名目录

function openReqProject(name) { _reqViewProject = name || ''; renderReqs(); }
function closeReqProject() { _reqViewProject = null; renderReqs(); }

/* ---------- 删除项目目录（超管）：目录下需求点转为未分配项目 ---------- */
function delReqProject(idx) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可删除项目目录'); return; }
  const name = reqProjectList()[idx];
  if (name === undefined) return;
  const list = S.requirements.filter(r => (r.project || '') === name);
  openModal('删除项目目录', `
    <p>确定删除项目目录「<b>${esc(name)}</b>」吗？</p>
    ${list.length
    ? `<p class="muted tiny" style="margin-top:6px">该目录下有 <b>${list.length}</b> 条需求点，删除目录后这些需求点将变为「未分配项目」，数据不会丢失。</p>`
    : '<p class="muted tiny" style="margin-top:6px">该目录下暂无需求点。</p>'}
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelReqProject(${idx})">确认删除</button>`);
}
function doDelReqProject(idx) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可删除项目目录'); closeModal(); return; }
  const name = reqProjectList()[idx];
  if (name === undefined) { closeModal(); return; }
  S.requirements.forEach(r => { if ((r.project || '') === name) r.project = ''; });
  S.options.projects = (S.options.projects || []).filter(p => p !== name);
  if ((S.options.projectModules || {})[name]) delete S.options.projectModules[name];
  persist(); closeModal(); toast(`已删除项目目录「${name}」`); renderReqs();
}

/* 全部项目目录：参数设置里的项目 + 需求点中实际出现的项目 */
function reqProjectList() {
  const set = new Set(S.options.projects || []);
  S.requirements.forEach(r => { if (r.project) set.add(r.project); });
  return [...set];
}

function filteredReqs() {
  const f = _ui.reqFilter || {};
  let list = [...S.requirements].sort((a, b) => String(a.code).localeCompare(String(b.code)));
  if (_reqViewProject !== null) list = list.filter(r => (r.project || '') === _reqViewProject);
  if (f.kw) {
    const kw = f.kw.toLowerCase();
    list = list.filter(r => [r.code, r.name, r.desc, r.module].join(' ').toLowerCase().includes(kw));
  }
  if (f.module) list = list.filter(r => (r.module || '') === f.module);
  if (f.status) list = list.filter(r => r.status === f.status);
  if (f.priority) list = list.filter(r => (r.priority || 'mid') === f.priority);
  return list;
}

function setReqFilter(k, v) {
  _ui.reqFilter = Object.assign({}, _ui.reqFilter, { [k]: v });
  saveUi();
  renderReqs();
  if (k === 'kw') {
    const inp = $('#req-kw');
    if (inp) { inp.focus(); inp.setSelectionRange(v.length, v.length); }
  }
}
function clearReqFilter() { _ui.reqFilter = {}; saveUi(); renderReqs(); }

function renderReqs() {
  const admin = typeof isAdmin === 'function' && isAdmin();
  S._reqSel = (S._reqSel || []).filter(id => S.requirements.some(r => r.id === id));
  if (_reqViewProject !== null) { renderReqDetail(_reqViewProject); return; }

  /* ----- 项目目录页 ----- */
  $('#topbar-actions').innerHTML = `
    <button class="btn primary" onclick="reqForm()">＋ 新增需求点</button>
    <button class="btn" onclick="exportReqs()">⬇ 导出全部 CSV</button>
    ${admin ? `<button class="btn" onclick="document.getElementById('req-file').click()">⬆ 导入 CSV</button>
    <button class="btn link sm" onclick="downloadReqTemplate()">下载导入模板</button>` : ''}
    <input type="file" id="req-file" accept=".csv,text/csv" hidden onchange="onReqFile(this)"/>`;

  const total = S.requirements.length;
  const done = S.requirements.filter(r => r.status === 'done').length;
  const pct = total ? Math.round(done / total * 100) : 0;
  const projects = reqProjectList();
  const unassigned = S.requirements.filter(r => !r.project);
  const dirRow = (name, list) => {
    const d = list.filter(r => r.status === 'done').length;
    const p = list.length ? Math.round(d / list.length * 100) : 0;
    const idx = projects.indexOf(name);
    return `<tr>
      <td><div style="font-weight:600">${name ? `📁 ${esc(name)}` : '<span class="muted">📂 未分配项目</span>'}</div></td>
      <td>${list.length}</td>
      <td>${d}</td>
      <td><div style="display:flex;align-items:center;gap:8px">
        <div class="bar ${list.length && p >= 100 ? 'green' : ''}" style="flex:1;min-width:52px"><i style="width:${p}%"></i></div>
        <span class="muted tiny" style="white-space:nowrap">${p}%</span>
      </div></td>
      <td><button class="btn sm primary" data-p="${esc(name)}" onclick="openReqProject(this.getAttribute('data-p'))">进入</button>
      ${admin && name ? `<button class="btn sm danger" onclick="delReqProject(${idx})">删除</button>` : ''}</td>
    </tr>`;
  };
  $('#view').innerHTML = `
    <div class="card req-head">
      <div><div class="muted tiny">需求完成率（全部项目）</div><div class="pct">${pct}%</div></div>
      <div class="bar green"><i style="width:${pct}%"></i></div>
      <div class="muted tiny">${done} / ${total} 项已完成</div>
    </div>
    <div class="card">
      ${projects.length || unassigned.length ? `<div class="table-wrap"><table>
        <thead><tr><th>项目目录</th><th style="width:90px">需求点</th><th style="width:90px">已完成</th><th style="width:170px">完成率</th><th style="width:90px">操作</th></tr></thead>
        <tbody>
          ${projects.map(p => dirRow(p, S.requirements.filter(r => r.project === p))).join('')}
          ${unassigned.length ? dirRow('', unassigned) : ''}
        </tbody>
      </table></div>` : `<div class="empty"><div class="big">📑</div>暂无需求点，点击右上角「新增需求点」或导入 CSV</div>`}
    </div>
    <div class="muted tiny" style="margin-top:10px">点击「进入」查看项目下的需求点；需求点的「项目」字段在编辑时选择，或导入 CSV 时通过「项目」列指定。</div>`;
}

/* ----- 项目目录内的需求点列表 ----- */
function renderReqDetail(project) {
  const f = _ui.reqFilter || {};
  const all = S.requirements.filter(r => (r.project || '') === project);
  const done = all.filter(r => r.status === 'done').length;
  const pct = all.length ? Math.round(done / all.length * 100) : 0;
  const hasFilter = f.kw || f.module || f.status || f.priority;

  $('#topbar-actions').innerHTML = `
    <button class="btn" onclick="closeReqProject()">⬅ 返回目录</button>
    <button class="btn primary" onclick="reqForm()">＋ 新增需求点</button>
    ${isAdmin() && S._reqSel.length ? `<button class="btn" onclick="openReqBatchSet()">⚙ 批量设置（${S._reqSel.length}）</button>
    <button class="btn danger" onclick="delReqSelected()">🗑 删除选中（${S._reqSel.length}）</button>` : ''}
    <button class="btn" onclick="exportReqs()">⬇ 导出 CSV</button>
    ${isAdmin() ? `<button class="btn" onclick="document.getElementById('req-file').click()">⬆ 导入 CSV</button>` : ''}
    <input type="file" id="req-file" accept=".csv,text/csv" hidden onchange="onReqFile(this)"/>`;

  $('#view').innerHTML = `
    <div class="card req-head">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span style="font-size:20px">${project ? '📁' : '📂'}</span>
        <div style="font-weight:600;font-size:16px">${project ? esc(project) : '未分配项目'}</div>
        <span class="chip">📑 ${all.length} 条需求点</span>
        <span class="chip">✅ ${done} 条已完成</span>
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin-top:10px">
        <div class="bar ${all.length && pct >= 100 ? 'green' : ''}" style="flex:1"><i style="width:${pct}%"></i></div>
        <span class="muted tiny" style="white-space:nowrap">${pct}%</span>
      </div>
    </div>
    <div class="filters">
      <input id="req-kw" placeholder="🔍 搜索编号 / 需求名称 / 说明…" style="width:240px" value="${esc(f.kw || '')}" oninput="kwType('req',this)" oncompositionstart="imeStart()" oncompositionend="kwApply('req',this)"/>
      <select onchange="setReqFilter('module',this.value)">
        <option value="">全部模块</option>
        ${(_reqViewProject ? modulesForProject(_reqViewProject) : (S.options.modules || [])).map(m => `<option value="${esc(m)}" ${f.module === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
      </select>
      <select onchange="setReqFilter('priority',this.value)">
        <option value="">全部优先级</option>
        ${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${f.priority === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <select onchange="setReqFilter('status',this.value)">
        <option value="">全部状态</option>
        ${Object.entries(REQ_STATUS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      ${hasFilter ? `<button class="btn sm" onclick="clearReqFilter()">清空筛选</button>` : ''}
      <span id="req-count" class="muted tiny" style="align-self:center;margin-left:auto"></span>
    </div>
    <div id="req-results"></div>`;
  renderReqResults();
}

/* 搜索时只刷新结果区，不重建筛选栏（保证输入法不被打断） */
function renderReqResults() {
  const box = $('#req-results');
  if (!box) return;
  const admin = typeof isAdmin === 'function' && isAdmin();
  const f = _ui.reqFilter || {};
  const list = filteredReqs();
  const hasFilter = f.kw || f.module || f.status || f.priority;
  const cnt = $('#req-count');
  if (cnt) cnt.textContent = `共 ${list.length} 条`;
  box.innerHTML = `
      <div class="card">
      ${list.length ? `<div class="table-wrap"><table>
        <thead><tr>${admin ? `<th style="width:34px"><input type="checkbox" class="row-check" ${list.length && list.every(r => S._reqSel.includes(r.id)) ? 'checked' : ''} onchange="toggleReqSelAll(this.checked)" title="全选 / 取消全选"/></th>` : ''}<th style="width:90px">编号</th><th>需求点</th><th style="width:64px">优先级</th><th style="width:110px">功能模块</th><th style="width:120px">进度</th><th style="width:90px">状态</th><th style="width:186px">操作</th></tr></thead>
        <tbody>${list.map(r => `<tr>
          ${admin ? `<td><input type="checkbox" class="row-check" ${(S._reqSel || []).includes(r.id) ? 'checked' : ''} onchange="toggleReqSel('${r.id}',this.checked)"/></td>` : ''}
          <td class="muted" style="font-family:'黑体',SimHei,sans-serif">${esc(r.code)}</td>
          <td><div style="font-weight:600">${esc(r.name)}</div><div class="muted tiny" style="margin-top:3px">${esc(r.desc || '—')}</div>
              ${r.assignee ? `<div style="margin-top:4px"><span class="tag member">👤 ${esc(r.assignee)}</span></div>` : ''}
              <div class="meta-line" style="margin-top:4px">${(r.remarks || []).length ? `<span class="chip">💬 ${(r.remarks || []).length} 条备注</span>` : ''}</div></td>
          <td><span class="tag p-${r.priority}">${PRIORITY[r.priority] || '中'}</span></td>
          <td>${r.module ? esc(r.module) : '<span class="muted">—</span>'}</td>
          <td><div style="display:flex;align-items:center;gap:8px">
            <div class="bar ${r.progress >= 100 ? 'green' : ''}" style="flex:1;min-width:52px"><i style="width:${parseProgress(r.progress)}%"></i></div>
            <span class="muted tiny" style="white-space:nowrap">${parseProgress(r.progress)}%</span>
          </div></td>
          <td>${(r.status === 'done' || r.status === 'terminated')
    ? `<span class="tag ${r.status === 'done' ? 'st-done' : 'st-terminated'}" title="状态已确认，不可再修改">${REQ_STATUS[r.status] || r.status}</span>`
    : `<select onchange="changeReqStatus('${r.id}',this.value)" class="mini-select">
            ${Object.entries(REQ_STATUS).map(([k, v]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>`}</td>
          <td>${r.status === 'terminated'
    ? `<span class="muted tiny">已终止，不可生成事项</span>${admin
      ? `<button class="btn sm" onclick="reqForm('${r.id}')">编辑</button><button class="btn sm danger" onclick="delReq('${r.id}')">删除</button>`
      : `<button class="btn sm" onclick="reqForm('${r.id}')">查看</button>`}`
    : `<button class="btn sm" ${r.genTaskId && S.tasks.some(t => t.id === r.genTaskId) ? 'style="background:var(--green);border-color:var(--green);color:#fff" title="已生成事项"' : ''} onclick="genTaskFromReq('${r.id}')">生成事项</button>
              <button class="btn sm" onclick="reqForm('${r.id}')">编辑</button>
              ${admin ? `<button class="btn sm danger" onclick="delReq('${r.id}')">删除</button>` : ''}`}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : `<div class="empty"><div class="big">📑</div>${hasFilter ? '没有符合条件的需求点' : '该项目暂无需求点，点击右上角「新增需求点」或导入 CSV'}</div>`}
    </div>`;
}

function changeReqStatus(id, status) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  // 已完成 / 已终止的需求点：状态确认后锁定，不可再修改
  if (r.status === 'done' || r.status === 'terminated') {
    toast(`该需求点已确认「${REQ_STATUS[r.status]}」，状态不可再修改`);
    renderReqs(); // 恢复下拉/标签显示
    return;
  }
  if (status === 'terminated') { renderReqs(); openReqTerminate(id); return; } // 恢复下拉显示，弹窗确认后再改
  if (status === 'done') { renderReqs(); openReqDoneConfirm(id); return; }
  r.status = status;
  persist(); toast('需求状态已更新'); renderReqs();
}

/* ---------- 需求点：标记已完成确认 ---------- */
function openReqDoneConfirm(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  openModal('完成确认', `
    <p>确定将需求点「<b>${esc(r.code)} ${esc(r.name)}</b>」标记为<b>已完成</b>吗？完成后进度将自动设为 100%。</p>
    <label style="display:flex;align-items:center;gap:8px;margin:12px 0;font-size:14px;cursor:pointer">
      <input type="checkbox" id="rd-verify" style="width:16px;height:16px" onchange="document.getElementById('rd-ok').disabled = !this.checked"/>
      已完成业务验证<span class="muted tiny"></span>
    </label>
    <div class="field"><label>完成日期</label><input id="rd-date" type="date"/></div>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" id="rd-ok" disabled onclick="doReqDone('${id}')">确认完成</button>`);
}
function doReqDone(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  // 未勾选「已完成业务验证」不可确认完成
  if (!$('#rd-verify') || !$('#rd-verify').checked) { toast('请先勾选「已完成业务验证」'); return; }
  const doneDate = $('#rd-date') ? $('#rd-date').value.trim() : '';
  if (!doneDate) { toast('请填写完成日期'); if ($('#rd-date')) $('#rd-date').focus(); return; }
  r.status = 'done';
  r.progress = 100;
  r.doneDate = doneDate;
  r.remarks = r.remarks || [];
  r.remarks.push({ id: uid('rk'), text: '已完成业务验证', by: (currentUser() || {}).username || '', at: Date.now() });
  persist(); closeModal(); toast('需求点已完成'); renderReqs();
}

/* ---------- 需求点：终止（终止原因 + 置换 + 客户已知悉，追加至备注） ---------- */
function openReqTerminate(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  openModal('终止需求点', `
    <div class="terminate-head"><span style="font-size:18px">⛔</span>
      <div><div style="font-weight:600">${esc(r.code)} ${esc(r.name)}</div>
      <div class="muted tiny" style="margin-top:2px">终止后该需求点不再推进，填写结果将追加至备注</div></div>
    </div>
    <div class="field" style="margin-top:14px"><label>终止原因 *</label><textarea id="rt-reason" style="min-height:90px" placeholder="请输入终止原因"></textarea></div>
    <div class="field" style="margin-top:4px"><label>补充勾选</label>
      <div class="ck-list" style="gap:10px 26px;padding:4px 0">
        <label class="ck-item"><input type="checkbox" id="rt-swap" onchange="document.getElementById('rt-swap-input').hidden = !this.checked"/><span>置换为其他需求</span></label>
        <label class="ck-item"><input type="checkbox" id="rt-include"/><span>置换工作量可包含</span></label>
        <label class="ck-item"><input type="checkbox" id="rt-known"/><span>客户已知悉</span></label>
      </div>
    </div>
    <div class="field" id="rt-swap-input" hidden style="margin-top:8px"><label>置换的功能点 *</label><input id="rt-swap-text" placeholder="填写置换后的功能点名称"/></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doReqTerminate('${id}')">确认终止</button>`);
}
function doReqTerminate(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  const reason = $('#rt-reason').value.trim();
  if (!reason) { toast('请输入终止原因'); $('#rt-reason').focus(); return; }
  const swap = $('#rt-swap').checked;
  const swapText = swap ? $('#rt-swap-text').value.trim() : '';
  if (swap && !swapText) { toast('勾选了「置换为其他需求」，请填写置换的功能点'); $('#rt-swap-text').focus(); return; }
  const include = $('#rt-include').checked;
  const known = $('#rt-known').checked;
  const me = (currentUser() || {}).username || '';
  // 勾选和填写的结果合并为一条备注
  const parts = [`终止原因：${reason}`];
  if (swap) parts.push(`置换为其他需求：${swapText}`);
  if (include) parts.push('置换工作量可包含');
  if (known) parts.push('客户已知悉');
  r.remarks = r.remarks || [];
  r.remarks.push({ text: parts.join('；'), by: me, at: Date.now() });
  r.status = 'terminated';
  persist(); closeModal(); toast('需求点已终止'); renderReqs();
}

function reqForm(id) {
  const r = id ? S.requirements.find(x => x.id === id) : null;
  const me = (currentUser() || {}).username || '';
  // 已终止的需求：普通用户以只读方式查看，超管仍可编辑
  const ro = !!(r && r.status === 'terminated' && !(typeof isAdmin === 'function' && isAdmin()));
  // 已完成 / 已终止的需求点：状态已确认锁定，不可再修改（但仍可查看）
  const statusLocked = !!(r && (r.status === 'done' || r.status === 'terminated'));
  _pendingReqRemarks = [];
  const nextCode = 'REQ-' + String(S.requirements.length + 1).padStart(3, '0');
  const curProject = r ? (r.project || '') : (_reqViewProject || '');
  const modules = modulesForProject(curProject);
  const projects = S.options.projects || [];
  openModal(ro ? '查看需求点（已终止）' : (r ? '编辑需求点' : '新增需求点'), `
    <div class="row2">
      <div class="field"><label>编号 *</label><input id="rf-code" value="${esc(r?.code || nextCode)}" placeholder="REQ-001"/></div>
      <div class="field"><label>优先级</label><select id="rf-priority">
        ${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${(r?.priority || 'mid') === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select></div>
    </div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr">
      <div class="field"><label>项目</label>${optionSelect('rf-project', projects, curProject, '未选择项目', "onProjectChange('rf')")}</div>
      <div class="field"><label>功能模块</label>${optionSelect('rf-module', modules, r?.module || '', '未选择模块')}</div>
      <div class="field"><label>预计工作量（人天）</label><input id="rf-workload" type="number" min="0" step="0.5" value="${r?.workload ?? ''}" placeholder="如 3 或 1.5"/></div>
    </div>
    <div class="field"><label>需求名称 *</label><input id="rf-name" value="${esc(r?.name || '')}" placeholder="例如：消息通知推送"/></div>
    <div class="field"><label>需求说明</label><textarea id="rf-desc">${esc(r?.desc || '')}</textarea></div>
    <div class="row2">
      <div class="field"><label>计划开始日期</label><input id="rf-planStart" type="date" value="${esc(r?.planStart || '')}" ${statusLocked ? 'disabled' : ''}/></div>
      <div class="field"><label>计划完成时间</label><input id="rf-planEnd" type="date" value="${esc(r?.planEnd || '')}" ${statusLocked ? 'disabled' : ''}/></div>
    </div>
    <div class="row2" style="grid-template-columns:1fr 1fr 1fr 1fr">
      <div class="field"><label>处理人</label>${optionSelect('rf-assignee', userNames(), r?.assignee || '', '未指派', null, statusLocked)}</div>
      <div class="field"><label>状态</label><select id="rf-status" ${statusLocked ? 'disabled' : ''}>
        ${Object.entries(REQ_STATUS).map(([k, v]) => `<option value="${k}" ${(r?.status || 'todo') === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      ${statusLocked ? '<div class="muted tiny" style="margin-top:4px">🔒 状态已确认，不可再修改</div>' : ''}</div>
      <div class="field"><label>进度（%）</label><input id="rf-progress" type="number" min="0" max="100" step="1" value="${r?.progress ?? 0}" placeholder="0-100" ${statusLocked ? 'disabled' : ''}/></div>
      <div class="field"><label>完成日期</label><input id="rf-doneDate" type="date" value="${esc(r?.doneDate || '')}" ${statusLocked ? 'disabled' : ''}/></div>
    </div>
    ${r && (r.remarks || []).length ? '' : ''}
    <div class="remark-block">
      <div class="field" style="margin-bottom:0"><label>备注</label>
        ${ro ? '' : `<div class="remark-row">
          <textarea id="rf-remark" placeholder="填写备注，点击右侧按钮单独保存…"></textarea>
          <button class="btn primary remark-save" onclick="addReqRemark('${id || ''}')">保存备注</button>
        </div>`}
      </div>
      <div id="req-remark-list" style="margin-top:10px"></div>
      ${ro ? '' : `<div class="muted tiny" style="margin-top:6px">填写人自动取当前登录账号：${esc(me ? me.username : '')}</div>`}
    </div>
  `, ro ? `
    <button class="btn" onclick="closeModal()">关闭</button>
  ` : `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveReq('${id || ''}')">保存</button>
  `);
  if (ro) document.querySelectorAll('.m-b input, .m-b select, .m-b textarea').forEach(el => { el.disabled = true; });
  renderReqRemarkList(id || '', ro);
  if (!ro) $('#rf-name').focus();
}

/* ---------- 需求点备注（与事项备注同样式，可单独保存/删除） ---------- */
let _pendingReqRemarks = []; // 新建需求点时暂存的备注

function renderReqRemarkList(reqId, readonly) {
  const box = $('#req-remark-list');
  if (!box) return;
  const r = reqId ? S.requirements.find(x => x.id === reqId) : null;
  const list = r ? (r.remarks || []) : _pendingReqRemarks;
  const admin = typeof isAdmin === 'function' && isAdmin();
  box.innerHTML = list.length ? list.map(m => `
    <div class="remark-item">
      <div class="remark-body">
        <div class="remark-meta muted tiny"><b>${esc(m.by || '—')}</b> · ${m.at ? fmtDateTime(m.at) : ''}</div>
        <div class="remark-text">${esc(m.text)}</div>
      </div>
      ${!readonly && admin ? `<button class="btn sm danger remark-del" onclick="delReqRemark('${reqId || ''}','${m.id}')">删除</button>` : ''}
    </div>`).join('')
    : `<div class="muted tiny">暂无备注</div>`;
}

function addReqRemark(reqId) {
  const inp = $('#rf-remark');
  const text = inp ? inp.value.trim() : '';
  if (!text) { toast('请填写备注内容'); if (inp) inp.focus(); return; }
  const remark = { id: uid('rk'), text, by: (currentUser() || {}).username || '', at: Date.now() };
  if (reqId) {
    const r = S.requirements.find(x => x.id === reqId);
    if (!r) return;
    r.remarks = r.remarks || [];
    r.remarks.push(remark);
    persist();
    inp.value = '';
    renderReqRemarkList(reqId);
    toast('备注已保存');
  } else {
    _pendingReqRemarks.push(remark);
    inp.value = '';
    renderReqRemarkList('');
    toast('备注已暂存，随需求点一起保存');
  }
}

function delReqRemark(reqId, rid) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('备注仅超级用户可删除'); return; }
  if (reqId) {
    const r = S.requirements.find(x => x.id === reqId);
    if (!r) return;
    r.remarks = (r.remarks || []).filter(m => m.id !== rid);
    persist();
    renderReqRemarkList(reqId);
  } else {
    _pendingReqRemarks = _pendingReqRemarks.filter(m => m.id !== rid);
    renderReqRemarkList('');
  }
  toast('备注已删除');
}

/* 进度解析：0-100 之间，非法值回退 0 */
function parseProgress(v) {
  const n = Math.round(parseFloat(String(v || '').trim()));
  return isNaN(n) || n < 0 ? 0 : n > 100 ? 100 : n;
}

function saveReq(id) {
  const name = $('#rf-name').value.trim();
  const code = $('#rf-code').value.trim();
  if (!name || !code) { toast('请填写编号和需求名称'); return; }
  const module = $('#rf-module').value;
  const project = $('#rf-project').value;
  const status = $('#rf-status').value;
  const progress = status === 'done' ? 100 : parseProgress($('#rf-progress').value);
  const data = {
    code,
    name,
    desc: $('#rf-desc').value.trim(),
    module,
    project,
    assignee: $('#rf-assignee') ? $('#rf-assignee').value : '',
    priority: $('#rf-priority').value,
    workload: parseWorkload($('#rf-workload').value),
    status,
    progress,
    planStart: $('#rf-planStart') ? $('#rf-planStart').value : '',
    planEnd: $('#rf-planEnd') ? $('#rf-planEnd').value : '',
    doneDate: $('#rf-doneDate') ? $('#rf-doneDate').value : ''
  };
  let target;
  if (id) {
    target = S.requirements.find(x => x.id === id);
    // 已完成 / 已终止的需求点：状态确认后锁定，以下字段保持原值不可修改
    if (target && (target.status === 'done' || target.status === 'terminated')) {
      data.planStart = target.planStart || '';
      data.planEnd = target.planEnd || '';
      data.assignee = target.assignee || '';
      data.status = target.status;
      data.progress = target.progress ?? 0;
      data.doneDate = target.doneDate || '';
    }
    Object.assign(target, data);
    toast('需求点已更新');
  } else {
    target = Object.assign({ id: uid('r'), remarks: [] }, data);
    S.requirements.push(target);
    toast('需求点已新增');
  }
  const me = (currentUser() || {}).username || '';
  // 未单独保存的备注草稿随需求点一起保存
  const draftText = $('#rf-remark') ? $('#rf-remark').value.trim() : '';
  const draft = draftText ? [{ id: uid('rk'), text: draftText, by: me, at: Date.now() }] : [];
  const allRemarks = _pendingReqRemarks.concat(draft);
  if (allRemarks.length) {
    target.remarks = (target.remarks || []).concat(allRemarks);
  }
  if (module && !S.options.modules.includes(module)) S.options.modules.push(module);
  if (project && !(S.options.projects || []).includes(project)) (S.options.projects = S.options.projects || []).push(project);
  // 项目-功能模块关联自动写入参数设置
  if (project && module) linkProjectModule(project, module);
  persist(); closeModal(); renderReqs();
}

function delReq(id) {
  const r = S.requirements.find(x => x.id === id);
  // 已终止的需求：普通用户不可删除
  if (r && r.status === 'terminated' && !(typeof isAdmin === 'function' && isAdmin())) { toast('已终止的需求点不可删除'); return; }
  openModal('删除需求点', `<p>确定删除需求点「<b>${esc(r.name)}</b>」吗？</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelReq('${id}')">确认删除</button>`);
}
function doDelReq(id) {
  S.requirements = S.requirements.filter(r => r.id !== id);
  persist(); closeModal(); toast('已删除'); renderReqs();
}

/* ---------- 需求点批量删除（超管） ---------- */
function toggleReqSel(id, checked) {
  S._reqSel = S._reqSel || [];
  S._reqSel = checked ? [...new Set(S._reqSel.concat(id))] : S._reqSel.filter(x => x !== id);
  renderReqs();
}
function toggleReqSelAll(checked) {
  S._reqSel = checked ? filteredReqs().map(r => r.id) : [];
  renderReqs();
}
function delReqSelected() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可批量删除'); return; }
  const ids = S._reqSel || [];
  if (!ids.length) { toast('请先勾选要删除的需求点'); return; }
  const names = S.requirements.filter(r => ids.includes(r.id)).map(r => esc(r.code + ' ' + r.name));
  openModal('批量删除需求点', `
    <p>确定删除选中的 <b style="color:var(--red)">${ids.length}</b> 个需求点吗？此操作不可恢复。</p>
    <div class="muted tiny" style="max-height:120px;overflow:auto;margin-top:8px">${names.join('<br>')}</div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelReqSelected()">确认删除</button>`);
}
function doDelReqSelected() {
  const ids = S._reqSel || [];
  S.requirements = S.requirements.filter(r => !ids.includes(r.id));
  S._reqSel = [];
  persist(); closeModal(); toast(`已删除 ${ids.length} 个需求点`); renderReqs();
}

/* ---------- 需求点：超级用户批量设置 ---------- */
function openReqBatchSet() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可批量设置'); return; }
  const ids = S._reqSel || [];
  if (!ids.length) { toast('请先勾选要设置的需求点'); return; }
  openModal('批量设置需求点', `
    <div class="muted tiny" style="margin-bottom:12px">将对选中的 <b>${ids.length}</b> 个需求点生效；<b>留空表示不修改该项</b>。</div>
    <div class="row2">
      <div class="field"><label>计划开始日期</label><input id="br-planStart" type="date"/></div>
      <div class="field"><label>计划完成日期</label><input id="br-planEnd" type="date"/></div>
    </div>
    <div class="row3">
      <div class="field"><label>处理人</label><select id="br-assignee"><option value="">不修改</option>${userNames().map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('')}</select></div>
      <div class="field"><label>状态</label><select id="br-status"><option value="">不修改</option>${Object.entries(REQ_STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
      <div class="field"><label>进度(%)</label><input id="br-progress" type="number" min="0" max="100" placeholder="0 - 100"/></div>
    </div>
    <div class="field"><label>完成日期</label><input id="br-doneDate" type="date"/></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="doReqBatchSet()">确认设置</button>
  `, true);
}

function doReqBatchSet() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可批量设置'); return; }
  const ids = S._reqSel || [];
  if (!ids.length) { toast('请先勾选要设置的需求点'); return; }
  const get = id => { const el = $('#' + id); return el ? String(el.value || '').trim() : ''; };
  const planStart = get('br-planStart'), planEnd = get('br-planEnd'), assignee = get('br-assignee');
  const status = get('br-status'), progressRaw = get('br-progress'), doneDate = get('br-doneDate');
  const progress = progressRaw === '' ? '' : Math.max(0, Math.min(100, parseInt(progressRaw, 10) || 0));
  if (!planStart && !planEnd && !assignee && !status && progressRaw === '' && !doneDate) {
    toast('请至少填写一项要设置的内容'); return;
  }
  let n = 0, locked = 0;
  S.requirements.forEach(r => {
    if (!ids.includes(r.id)) return;
    // 已完成 / 已终止的需求点字段锁定，批量设置跳过
    if (r.status === 'done' || r.status === 'terminated') { locked++; return; }
    if (planStart) r.planStart = planStart;
    if (planEnd) r.planEnd = planEnd;
    if (assignee) r.assignee = assignee;
    if (status) r.status = status;
    if (progressRaw !== '') r.progress = progress;
    if (doneDate) r.doneDate = doneDate;
    n++;
  });
  persist(); closeModal(); toast(`已批量设置 ${n} 个需求点${locked ? `；跳过 ${locked} 个已完成/已终止需求` : ''}`); renderReqs();
}

/* ============ 需求点：CSV 导出 ============ */
const REQ_CSV_HEAD = ['编号', '需求名称', '需求说明', '功能模块', '项目', '处理人', '优先级', '预计工作量(人天)', '进度(%)', '状态', '计划开始日期', '计划完成时间', '完成日期', '备注'];

function exportReqs() {
  let list = [...S.requirements];
  // 项目目录内导出：仅导出该项目；目录页导出全部
  if (_reqViewProject !== null) list = list.filter(r => (r.project || '') === _reqViewProject);
  list.sort((a, b) => String(a.code).localeCompare(String(b.code)));
  if (!list.length) { toast('当前没有可导出的需求点'); return; }
  const rows = list.map(r => [r.code, r.name, r.desc || '', r.module || '', r.project || '', r.assignee || '', PRIORITY[r.priority] || '中', r.workload ?? '', parseProgress(r.progress), REQ_STATUS[r.status] || '待开发', r.planStart || '', r.planEnd || '', r.doneDate || '', (r.remarks || []).map(m => (m.by ? m.by + '：' : '') + m.text).join('；')]);
  const tag = _reqViewProject !== null ? (_reqViewProject ? '_' + sanitizeFileName2(_reqViewProject) : '_未分配') : '';
  downloadCSV(`需求清单${tag}_${fmtDate(Date.now())}.csv`, toCSV(REQ_CSV_HEAD, rows));
  toast(`已导出 ${list.length} 个需求点`);
}

/* ============ 需求点：生成事项 ============ */
/* 需求点预填数据：点击「生成事项」后先打开编辑事项弹窗，保存后才真正生成 */
let _reqPrefill = null;

function genTaskFromReq(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  // 已终止的需求不可再生成事项
  if (r.status === 'terminated') { toast('已终止的需求点不可生成事项'); return; }
  // 防止重复生成：已生成过且事项仍存在时需确认
  if (r.genTaskId && S.tasks.some(t => t.id === r.genTaskId)) {
    openModal('生成事项', `<p>需求点「<b>${esc(r.code)} ${esc(r.name)}</b>」已经生成过事项，确定再生成一条吗？</p>`, `
      <button class="btn" onclick="closeModal()">取消</button>
      <button class="btn primary" onclick="doGenTaskFromReq('${id}')">再生成一条</button>
    `);
    return;
  }
  doGenTaskFromReq(id);
}

function doGenTaskFromReq(id) {
  const r = S.requirements.find(x => x.id === id);
  if (!r) return;
  // 已完成的需求点生成事项时，问题分类默认「需求维护」
  if (r.status === 'done' && !(S.options.categories || []).includes('需求维护')) (S.options.categories = S.options.categories || []).push('需求维护');
  _reqPrefill = { reqId: r.id, code: r.code, name: r.name, desc: r.desc || '', module: r.module || '', project: r.project || '', priority: r.priority || 'mid', assignee: r.assignee || '', planStart: r.planStart || '', planEnd: r.planEnd || '', category: r.status === 'done' ? '需求维护' : '需求' };
  taskForm('');
}

/* 保存事项时若带需求点预填：写入 genTaskId 关联并发通知 */
function applyReqPrefill(taskId) {
  const p = _reqPrefill;
  _reqPrefill = null;
  if (!p) return;
  const r = S.requirements.find(x => x.id === p.reqId);
  if (!r) return;
  r.genTaskId = taskId;
  // 通知发给实际保存的事项处理人（弹窗中可能已修改处理人，不能沿用需求点预填值）
  const t = S.tasks.find(x => x.id === taskId);
  const assignee = t && t.assignee ? t.assignee : (p.assignee || '');
  addNotify('status', `已从需求点「${r.code} ${r.name}」生成事项，并指派给${assignee || '（未指定）'}`, { to: assignee ? [assignee] : [] });
  toast(`已从需求点「${r.code} ${r.name}」生成事项，并指派给${assignee || '（未指定）'}`);
}

/* ============ 需求点：CSV 导入 ============ */
const REQ_HEAD_ALIAS = {
  code: ['编号', '需求编号', '需求点编号', 'code', 'id'],
  name: ['需求名称', '名称', '需求点', 'name', 'title'],
  desc: ['需求说明', '说明', '描述', 'desc', 'description'],
  module: ['功能模块', '模块', '所属模块', 'module'],
  project: ['项目', '所属项目', '项目名称', 'project'],
  assignee: ['处理人', '负责人', 'assignee'],
  priority: ['优先级', 'priority'],
  workload: ['预计工作量(人天)', '预计工作量（人天）', '预计工作量', '工作量(人天)', '工作量', '工时', 'workload'],
  progress: ['进度(%)', '进度', '完成进度', 'progress'],
  status: ['状态', 'status'],
  planStart: ['计划开始日期', '计划开始时间', '计划开始', 'planStart'],
  planEnd: ['计划完成时间', '计划完成日期', '计划完成', 'planEnd'],
  doneDate: ['完成日期', '完成时间', 'doneDate'],
  remarks: ['备注', '备注信息', 'remarks', 'remark']
};
function pickReq(obj, field) {
  const keys = Object.keys(obj);
  for (const alias of REQ_HEAD_ALIAS[field]) {
    const hit = keys.find(k => k.toLowerCase() === alias.toLowerCase());
    if (hit !== undefined && obj[hit] !== '') return obj[hit];
  }
  return '';
}
function parseReqStatus(v) {
  v = String(v || '').trim();
  // 「待开发」必须先于「开发」判断，避免被误识别为开发中
  if (!v || /待开发|待办|todo/i.test(v)) return 'todo';
  if (/完成|上线|发布|done|closed|release|live/i.test(v)) return 'done';
  if (/终止|作废|terminate|cancel|stop|discard/i.test(v)) return 'terminated';
  if (/测试|验收|test|qa/i.test(v)) return 'testing';
  if (/开发|进行|doing|dev|progress|wip/i.test(v)) return 'dev';
  return 'todo';
}

function onReqFile(input) {
  if (!canImport()) { input.value = ''; return; }
  const file = input.files && input.files[0];
  if (!file) return;
  readFileText(file, text => {
    input.value = '';
    const rows = parseCSV(text);
    if (rows.length < 2) { toast('CSV 内容为空或缺少表头行'); return; }
    const objs = csvToObjects(rows);
    const items = [], skipped = [];
    const headers = rows[0].map(h => h.trim());
    let seq = S.requirements.length;
    objs.forEach((o, i) => {
      const name = pickReq(o, 'name').trim();
      if (!name) { skipped.push(`第 ${i + 2} 行：缺少需求名称`); return; }
      seq++;
      items.push({
        id: uid('r'),
        code: pickReq(o, 'code').trim() || 'REQ-' + String(seq).padStart(3, '0'),
        name,
        desc: pickReq(o, 'desc').trim(),
        module: pickReq(o, 'module').trim(),
        project: pickReq(o, 'project').trim(),
        assignee: pickReq(o, 'assignee').trim(),
        priority: parsePriority(pickReq(o, 'priority')),
        workload: parseWorkload(pickReq(o, 'workload')),
        progress: parseProgress(pickReq(o, 'progress')),
        status: parseReqStatus(pickReq(o, 'status')),
        planStart: pickReq(o, 'planStart').trim(),
        planEnd: pickReq(o, 'planEnd').trim(),
        doneDate: pickReq(o, 'doneDate').trim(),
        remarks: (() => { const s = pickReq(o, 'remarks').trim(); return s ? [{ text: s, by: '', at: Date.now() }] : []; })()
      });
    });
    if (!items.length) { toast(`未识别到有效数据（读取到表头：${headers.join(' | ')}），请确认列名为「需求名称」等`); return; }
    // 在某个项目目录内导入时，需求点统一归入当前项目（CSV「项目」列被覆盖）
    if (_reqViewProject !== null) items.forEach(it => { it.project = _reqViewProject; });
    _pendingImport = { kind: 'reqs', items };
    showImportPreview('导入需求点', items, [
      ['code', '编号'],
      ['name', '需求名称'],
      ['module', '功能模块'],
      ['project', '项目'],
      ['assignee', '处理人'],
      ['priority', '优先级', v => PRIORITY[v] || '中'],
      ['workload', '预计工作量(人天)'],
      ['progress', '进度(%)', v => parseProgress(v) + '%'],
      ['status', '状态', v => REQ_STATUS[v] || '待开发'],
      ['planStart', '计划开始日期', v => v || '—'],
      ['planEnd', '计划完成时间', v => v || '—'],
      ['doneDate', '完成日期', v => v || '—'],
      ['remarks', '备注', v => (v || []).map(m => m.text).join('；') || '—']
    ], skipped);
  });
}

/* ============ 页面：资料文件 ============ */
const DOC_TYPES = { web: '网页', file: '文件', text: '文本', form: '表单' };
const DOC_ICONS = { web: '🌐', file: '📄', text: '📝', form: '🧾' };

function docType(d) {
  return d.type || (/^https?:/i.test(d.url || '') ? 'web' : 'file');
}

/* 根据填写内容计算可跳转的地址：网页 URL / 本地路径(盘符、UNC) → file:/// */
function docHref(d) {
  const u = String(d.url || '').trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (/^file:\/\//i.test(u)) return encodeURI(u);
  if (/^[a-zA-Z]:[\\/]/.test(u)) return encodeURI('file:///' + u.replace(/[\\/]+/g, '/'));
  if (/^\\+/.test(u)) return encodeURI('file://' + u.replace(/^[\\/]+/, '').replace(/[\\/]+/g, '/'));
  if (/^www\./i.test(u)) return 'https://' + u;
  return encodeURI(u);
}

function renderDocs() {
  $('#topbar-actions').innerHTML = `<button class="btn primary" onclick="docForm()">＋ 新增资料</button>`;
  $('#view').innerHTML = `
    <div class="filters">
      <input id="doc-kw" placeholder="🔍 搜索资料名称 / 内容 / 链接…" style="width:260px" value="${esc(_ui.docKw || '')}" oninput="kwType('doc',this)" oncompositionstart="imeStart()" oncompositionend="kwApply('doc',this)"/>
      <span id="doc-count" class="muted tiny" style="align-self:center;margin-left:auto"></span>
    </div>
    <div id="doc-results"></div>`;
  renderDocResults();
}

/* 资料管理权限：超管可管理全部；普通用户可编辑/删除自己添加的资料（表单快照仅超管） */
function canManageDoc(d) {
  if (typeof isAdmin === 'function' && isAdmin()) return true;
  if (!d || d.type === 'form') return false;
  const me = typeof currentUser === 'function' ? currentUser() : null;
  return !!me && !!d.createdBy && d.createdBy === me.username;
}

function renderDocResults() {
  const box = $('#doc-results');
  if (!box) return;
  const admin = typeof isAdmin === 'function' && isAdmin();
  const kwRaw = _ui.docKw || '';
  const kw = kwRaw.toLowerCase();
  let list = [...S.docs].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (kw) list = list.filter(d => [d.name, d.content, d.url].join(' ').toLowerCase().includes(kw));
  const cnt = $('#doc-count');
  if (cnt) cnt.textContent = kwRaw ? `匹配 ${list.length} / ${S.docs.length} 条` : `共 ${list.length} 条`;
  box.innerHTML = `
    <div class="muted tiny" style="margin-bottom:14px">类型「网页」填 http/https 链接；类型「文件」填本地路径（如 D:/docs/xxx.pdf 或 共享盘路径）；类型「文本」直接输入文字内容，点击名称查看；类型「表单」由灵活表单关闭后归档生成，只读、可导出 CSV。</div>
    <div class="card">
      ${list.length ? `<div class="table-wrap"><table>
        <thead><tr><th>资料名称</th><th style="width:70px">类型</th><th>内容 / 链接 / 路径</th><th style="width:110px">添加时间</th><th style="width:${list.some(canManageDoc) ? '190px' : '90px'}">操作</th></tr></thead>
        <tbody>${list.map(d => {
    const type = docType(d);
    const icon = DOC_ICONS[type] || '📄';
    let nameCell, midCell, opsCell;
    if (type === 'text') {
      nameCell = `<a class="doc-link" href="javascript:void(0)" onclick="viewDocText('${d.id}')" title="点击查看文本内容">${icon} ${esc(d.name)}</a>`;
      const c = String(d.content || '');
      midCell = `<span class="muted tiny" title="${esc(c)}">${esc(c.slice(0, 40))}${c.length > 40 ? '…' : ''}</span>`;
    } else if (type === 'form') {
      const fd = d.formData || {};
      nameCell = `<a class="doc-link" href="javascript:void(0)" onclick="viewFormDoc('${d.id}')" title="点击查看表单记录">${icon} ${esc(d.name)}</a>`;
      midCell = `<span class="muted tiny">🗂 ${(fd.fields || []).length} 个字段 · ${(fd.records || []).length} 条记录（只读快照）</span>`;
    } else {
      nameCell = `<a class="doc-link" href="${esc(docHref(d))}" target="_blank" rel="noopener" title="${esc(d.url)}">${icon} ${esc(d.name)}</a>`;
      midCell = `<span class="muted tiny" style="display:inline-block;vertical-align:middle;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.url)}</span>`;
    }
    if (type === 'form') {
      opsCell = `<button class="btn sm" onclick="exportFormDoc('${d.id}')">⬇ 导出 CSV</button>
              ${admin ? `<button class="btn sm danger" onclick="delDoc('${d.id}')">删除</button>` : ''}`;
    } else {
      opsCell = canManageDoc(d) ? `<button class="btn sm" onclick="docForm('${d.id}')">编辑</button>
              <button class="btn sm danger" onclick="delDoc('${d.id}')">删除</button>` : '<span class="muted tiny">—</span>';
    }
    return `<tr>
          <td>${nameCell}</td>
          <td><span class="tag ${type === 'file' ? 'p-low' : 'p-mid'}">${DOC_TYPES[type] || type}</span></td>
          <td class="muted tiny" style="max-width:320px">${midCell}</td>
          <td class="muted tiny">${d.createdAt ? fmtDate(d.createdAt) : '—'}</td>
          <td>${opsCell}</td>
        </tr>`;
  }).join('')}</tbody>
      </table></div>` : `<div class="empty"><div class="big">📁</div>${kwRaw ? '没有匹配的资料' : '暂无资料，点击右上角「新增资料」开始'}</div>`}
    </div>`;
}

/* 轻量 Markdown 渲染（零依赖）：标题/粗斜体/删除线/行内与围栏代码/链接图片/有序无序列表/引用/分隔线 */
function mdToHtml(src) {
  const escHtml = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let text = escHtml(src);
  const codeBlocks = [];
  text = text.replace(/```([^\n]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    codeBlocks.push(`<pre class="md-code"><code>${code.replace(/\n$/, '')}</code></pre>`);
    return '\u0000C' + (codeBlocks.length - 1) + '\u0000';
  });
  const inline = s => s
    .replace(/`([^`]+)`/g, '<code class="md-inline">$1</code>')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img alt="$1" src="$2" style="max-width:100%;border-radius:6px"/>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--blue,#2563eb)">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  const lines = text.split('\n');
  let html = '', list = null, para = [];
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join('<br>'))}</p>`; para = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const cb = line.match(/^\u0000C(\d+)\u0000\s*$/);
    if (cb) { flushPara(); closeList(); html += codeBlocks[+cb[1]]; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) { flushPara(); closeList(); const lv = h[1].length; html += `<h${lv} class="md-h md-h${lv}">${inline(h[2])}</h${lv}>`; continue; }
    if (/^(---+|\*\*\*+|___+)\s*$/.test(line)) { flushPara(); closeList(); html += '<hr class="md-hr">'; continue; }
    const bq = line.match(/^&gt;\s?(.*)/);
    if (bq) { flushPara(); closeList(); html += `<blockquote class="md-quote">${inline(bq[1])}</blockquote>`; continue; }
    const ul = line.match(/^[-*+]\s+(.*)/);
    const ol = line.match(/^\d+[.、]\s+(.*)/);
    if (ul) { flushPara(); if (list !== 'ul') { closeList(); html += '<ul class="md-list">'; list = 'ul'; } html += `<li>${inline(ul[1])}</li>`; continue; }
    if (ol) { flushPara(); if (list !== 'ol') { closeList(); html += '<ol class="md-list">'; list = 'ol'; } html += `<li>${inline(ol[1])}</li>`; continue; }
    if (!line.trim()) { flushPara(); closeList(); continue; }
    para.push(line);
  }
  flushPara(); closeList();
  return html;
}

/* 查看文本类型资料（Markdown 渲染） */
function viewDocText(id) {
  const d = S.docs.find(x => x.id === id);
  if (!d) return;
  openModal(`文本：${d.name}`, `
    <div class="md-body" style="background:var(--bg,#f6f7f9);border-radius:8px;padding:16px 18px;max-height:460px;overflow:auto;font-size:14px;line-height:1.8">${mdToHtml(d.content || '') || '<span class="muted">（空内容）</span>'}</div>
  `, `<button class="btn" onclick="closeModal()">关闭</button>`, true);
}

/* 查看归档的表单（传统表格只读样式） */
function viewFormDoc(id) {
  const d = S.docs.find(x => x.id === id && x.type === 'form');
  if (!d) return;
  const fd = d.formData || {};
  const fields = fd.fields || [];
  const records = [...(fd.records || [])].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const head = fields.map(f => `<th>${esc(f.label)}</th>`).join('') + `<th style="width:90px">提交人</th><th style="width:110px">提交时间</th>`;
  const rows = records.map(r => `<tr>${fields.map(f => {
    const v = (r.values || {})[f.id];
    const text = f.type === 'checkbox' ? (Array.isArray(v) ? v.join('、') : '') : (v === 0 ? '0' : (v ?? ''));
    return `<td>${String(text) !== '' ? cellTextHtml(text) : '<span class="muted">—</span>'}</td>`;
  }).join('')}<td class="muted tiny">${esc(r.createdBy || '—')}</td><td class="muted tiny">${r.createdAt ? fmtDateTime(r.createdAt) : '—'}</td></tr>`).join('');
  openModal(`表单：${fd.title || d.name}`, `
    ${fd.desc ? `<p class="muted tiny" style="margin-top:0">${esc(fd.desc)}</p>` : ''}
    ${records.length ? `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">该表单没有填写记录。</p>'}
    <p class="muted tiny" style="margin-bottom:0">📋 只读快照${d.createdAt ? `，归档于 ${fmtDateTime(d.createdAt)}` : ''}；源表单已关闭不再变更，如源表单再次归档会更新此快照。</p>
  `, `
    <button class="btn" onclick="exportFormDoc('${d.id}')">⬇ 导出 CSV</button>
    <button class="btn" onclick="closeModal()">关闭</button>
  `, true);
}

/* 导出归档表单的记录 CSV */
function exportFormDoc(id) {
  const d = S.docs.find(x => x.id === id && x.type === 'form');
  if (!d) return;
  const fd = d.formData || {};
  const fields = fd.fields || [], records = fd.records || [];
  if (!records.length) { toast('该表单没有填写记录'); return; }
  const head = fields.map(f => f.label).concat(['提交人', '提交时间']);
  const rows = records.map(r => fields.map(f => {
    const v = (r.values || {})[f.id];
    return f.type === 'checkbox' ? (Array.isArray(v) ? v.join('、') : '') : (v === 0 ? '0' : (v || ''));
  }).concat([r.createdBy || '', r.createdAt ? fmtDateTime(r.createdAt) : '']));
  downloadCSV(`${sanitizeFileName2(fd.title || d.name)}_记录.csv`, toCSV(head, rows));
  toast(`已导出 ${records.length} 条记录`);
}

function docForm(id) {
  const d = id ? S.docs.find(x => x.id === id) : null;
  if (id && !canManageDoc(d)) { toast('只能编辑自己添加的资料'); return; }
  const type = d ? docType(d) : 'web';
  if (type === 'form') { viewFormDoc(id); return; }
  openModal(d ? '编辑资料' : '新增资料', `
    <div class="row2">
      <div class="field"><label>类型</label>
        <select id="df-type" onchange="docTypeChange()">
          <option value="web" ${type === 'web' ? 'selected' : ''}>网页</option>
          <option value="file" ${type === 'file' ? 'selected' : ''}>文件</option>
          <option value="text" ${type === 'text' ? 'selected' : ''}>文本</option>
        </select>
      </div>
      <div class="field"><label>资料名称 *</label><input id="df-name" value="${esc(d?.name || '')}" placeholder="例如：项目需求说明书"/></div>
    </div>
    <div class="field" id="df-url-wrap"><label id="df-url-label">链接 URL *</label><input id="df-url" value="${esc(d?.url || '')}" placeholder="https://…"/></div>
    <div class="field" id="df-text-wrap" hidden><label>文本内容 *</label><textarea id="df-text" style="min-height:180px" placeholder="请输入文本内容…">${esc(d?.content || '')}</textarea></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveDoc('${id || ''}')">保存</button>
  `);
  docTypeChange();
  $('#df-name').focus();
}

function docTypeChange() {
  const t = $('#df-type');
  if (!t) return;
  const isText = t.value === 'text';
  const urlWrap = $('#df-url-wrap');
  const textWrap = $('#df-text-wrap');
  if (urlWrap) urlWrap.hidden = isText;
  if (textWrap) textWrap.hidden = !isText;
  if (!isText) {
    const inp = $('#df-url');
    const lab = $('#df-url-label');
    if (!inp) return;
    if (t.value === 'file') {
      if (lab) lab.textContent = '本地路径 *';
      inp.placeholder = '例如：D:\\docs\\需求说明书.pdf 或 \\\\服务器\\共享\\文件.docx';
    } else {
      if (lab) lab.textContent = '链接 URL *';
      inp.placeholder = 'https://…';
    }
  }
}

function saveDoc(id) {
  const name = $('#df-name').value.trim();
  const type = $('#df-type').value;
  if (type === 'text') {
    const content = ($('#df-text') ? $('#df-text').value : '').trim();
    if (!name) { toast('请填写资料名称'); return; }
    if (!content) { toast('请填写文本内容'); return; }
    if (id) {
      const exist = S.docs.find(x => x.id === id);
      if (!canManageDoc(exist)) { toast('只能编辑自己添加的资料'); return; }
      Object.assign(exist, { name, type, url: '', content });
      toast('资料已更新');
    } else {
      S.docs.unshift({ id: uid('d'), name, type, url: '', content, createdAt: Date.now(), createdBy: (currentUser() || {}).username || '' });
      toast('资料已新增');
    }
    persist(); closeModal(); renderDocs();
    return;
  }
  let url = $('#df-url').value.trim();
  if (!name) { toast('请填写资料名称'); return; }
  if (!url) { toast(type === 'file' ? '请填写本地路径' : '请填写链接 URL'); return; }
  if (type === 'web') {
    if (!/^https?:\/\//i.test(url)) {
      if (/^www\./i.test(url)) url = 'https://' + url;
      else { toast('链接需以 http:// 或 https:// 开头'); return; }
    }
    try { new URL(url); } catch (e) { toast('链接格式不正确'); return; }
  } else {
    /* 文件：支持 file://、盘符路径（D:\ 或 D:/）、UNC 共享路径（\\server\share） */
    if (!/^(file:\/\/|[a-zA-Z]:[\\/]|\\\\)/.test(url)) { toast('路径需为 file:// 开头、盘符路径（D:\…）或共享路径（\\\\服务器\\…）'); return; }
  }
  if (id) {
    const d = S.docs.find(x => x.id === id);
    if (!canManageDoc(d)) { toast('只能编辑自己添加的资料'); return; }
    Object.assign(d, { name, type, url });
    toast('资料已更新');
  } else {
    S.docs.unshift({ id: uid('d'), name, type, url, createdAt: Date.now(), createdBy: (currentUser() || {}).username || '' });
    toast('资料已新增');
  }
  persist(); closeModal(); renderDocs();
}

function delDoc(id) {
  const d = S.docs.find(x => x.id === id);
  if (!canManageDoc(d)) { toast('只能删除自己添加的资料'); return; }
  openModal('删除资料', `<p>确定删除资料「<b>${esc(d.name)}</b>」吗？${d.type === 'form' ? '仅删除此表单快照，不影响源表单模板。' : d.type === 'text' ? '仅删除此文本资料记录。' : '仅删除记录，不影响链接指向的文件。'}</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelDoc('${id}')">确认删除</button>`);
}
function doDelDoc(id) {
  if (!canManageDoc(S.docs.find(x => x.id === id))) { toast('只能删除自己添加的资料'); return; }
  S.docs = S.docs.filter(d => d.id !== id);
  persist(); closeModal(); toast('已删除'); renderDocs();
}
/* ============ 页面四：工作统计 ============ */
function statsProjectList() {
  const set = new Set(S.options.projects || []);
  S.tasks.forEach(t => { if (t.project) set.add(t.project); });
  S.requirements.forEach(r => { if (r.project) set.add(r.project); });
  return [...set];
}
function setStatsFilter(k, v) {
  _ui.statsFilter = Object.assign({}, _ui.statsFilter, { [k]: v });
  saveUi();
  renderStats();
}
function clearStatsFilter() { _ui.statsFilter = {}; saveUi(); renderStats(); }

function dayStart(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function weekStart(ts) {
  const d = new Date(dayStart(ts));
  const wd = (d.getDay() + 6) % 7; // 周一为一周起点
  d.setDate(d.getDate() - wd);
  return d.getTime();
}
/* 一览卡片的日期选择：按用户界面状态保存；空表示今天/本周 */
function overviewDate(kind) {
  const v = (_ui['ov' + kind] || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fmtDate(Date.now());
}
function setOverviewDate(kind, v) {
  _ui['ov' + kind] = /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '';
  saveUi();
  renderStats();
}
/* 把 YYYY-MM-DD 解析为本地当天起点 */
function parseDay(v) { const [y, m, d] = String(v).split('-').map(Number); return new Date(y, m - 1, d).getTime(); }

/* 一览卡片内容（指定日期）：
   处理 = [from, to) 内跟踪记录（排除「已完成。」「已终止。」归档文案），同一事项多条以句号分隔；
   完成 = [from, to) 内归档（已完成/已终止）事项标题与状态 */
function overviewCardHtml(list, from, to, scopeLabel) {
  const groups = new Map();
  list.forEach(t => {
    (t.tracks || []).forEach(r => {
      if (!(r.time >= from && r.time < to)) return;
      const txt = String(r.text || '').trim();
      if (!txt || /^(已完成|已终止)[。.]/.test(txt)) return;
      const title = t.title || '未命名事项';
      if (!groups.has(title)) groups.set(title, []);
      const g = groups.get(title);
      if (!g.some(x => x.text === txt)) g.push({ text: txt, time: r.time || 0 });
    });
  });
  const processed = [...groups.entries()].map(([title, arr]) => {
    arr.sort((a, b) => a.time - b.time);
    return `<div class="ov-row"><b>${esc(title)}</b><span class="ov-sub">${arr.map(x => esc(x.text)).join('。')}</span></div>`;
  }).join('') || '<div class="muted tiny">暂无处理记录</div>';

  const doneTime = t => {
    if (t.doneAt) return t.doneAt;
    const arc = (t.tracks || []).filter(r => /^(已完成|已终止)[。.]/.test(String(r.text || ''))).map(r => r.time || 0);
    return arc.length ? Math.max(...arc) : 0;
  };
  const doneList = list.filter(t => (t.status === 'done' || t.status === 'terminated') && doneTime(t) >= from && doneTime(t) < to);
  const done = doneList.map(t => `<div class="ov-row"><b>${esc(t.title || '未命名事项')}</b><span class="ov-sub">${TASK_STATUS[t.status]}</span></div>`).join('') || '<div class="muted tiny">暂无完成事项</div>';

  return `<div class="ov-sec"><div class="ov-h">${scopeLabel}处理</div>${processed}</div>
    <div class="ov-sec"><div class="ov-h">${scopeLabel}完成</div>${done}</div>`;
}

function renderStats() {
  $('#topbar-actions').innerHTML = '';
  // 普通用户只查看自己的统计情况；超管看全部
  const admin = typeof isAdmin === 'function' && isAdmin();
  const meName = ((typeof currentUser === 'function' ? currentUser() : null) || {}).username || '';
  const sf = _ui.statsFilter || {};
  let myTasks = admin ? [...S.tasks] : S.tasks.filter(t => taskAssignees(t).includes(meName) || t.createdBy === meName);
  let myReqs = admin ? [...S.requirements] : S.requirements.filter(r => r.assignee === meName);
  if (sf.project) {
    myTasks = myTasks.filter(t => (t.project || '') === sf.project);
    myReqs = myReqs.filter(r => (r.project || '') === sf.project);
  }
  const total = myTasks.length;
  const c = { todo: 0, doing: 0, testing: 0, touchan: 0, done: 0, terminated: 0 };
  myTasks.forEach(t => { if (c[t.status] !== undefined) c[t.status]++; });
  const overdue = myTasks.filter(t => !isArchived(t.status) && t.due && new Date(t.due + 'T23:59:59') < new Date()).length;

  const byMember = {};
  myTasks.forEach(t => {
    const list = taskAssignees(t);
    (list.length ? list : ['未指派']).forEach(m => {
      byMember[m] = byMember[m] || { total: 0, done: 0 };
      byMember[m].total++;
      if (t.status === 'done') byMember[m].done++;
    });
  });
  const maxMember = Math.max(1, ...Object.values(byMember).map(v => v.total));

  const byModule = {};
  myTasks.forEach(t => {
    const m = t.module || '未归类';
    byModule[m] = (byModule[m] || 0) + 1;
  });
  const maxModule = Math.max(1, ...Object.values(byModule));

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const next = d.getTime() + 86400e3;
    days.push({
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      count: myTasks.filter(t => t.doneAt && t.doneAt >= d.getTime() && t.doneAt < next).length
    });
  }
  const maxDay = Math.max(1, ...days.map(d => d.count));
  const barW = 32, gap = 14, chartH = 90;
  const chartW = days.length * (barW + gap) + gap;
  const trendSvg = `<svg viewBox="0 0 ${chartW} ${chartH + 22}" style="width:100%;max-width:${chartW}px;display:block">
    ${days.map((d, i) => {
    const h = Math.round(d.count / maxDay * chartH);
    const x = gap + i * (barW + gap);
    return `<rect x="${x}" y="${chartH - h}" width="${barW}" height="${h}" rx="4" fill="${d.count ? '#2563eb' : '#e5e9f0'}"/>
      <text x="${x + barW / 2}" y="${chartH - h - 5}" text-anchor="middle" font-size="11" fill="${d.count ? '#2563eb' : '#9ca3af'}" font-weight="600">${d.count || ''}</text>
      <text x="${x + barW / 2}" y="${chartH + 16}" text-anchor="middle" font-size="11" fill="#6b7280">${d.label}</text>`;
  }).join('')}
  </svg>`;

  const rt = myReqs.length;
  const rd = myReqs.filter(r => r.status === 'done').length;
  const rpct = rt ? Math.round(rd / rt * 100) : 0;

  $('#view').innerHTML = `
    <div class="filters">
      <select onchange="setStatsFilter('project',this.value)" title="按项目筛选统计">
        <option value="">全部项目</option>
        ${statsProjectList().map(p => `<option value="${esc(p)}" ${sf.project === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
      </select>
      ${sf.project ? `<button class="btn sm" onclick="clearStatsFilter()">清空筛选</button>` : ''}
      <span class="muted tiny" style="align-self:center;margin-left:auto">${sf.project ? `当前统计范围：${esc(sf.project)}` : '当前统计范围：全部项目'}${admin ? '' : '（仅我的数据）'}</span>
    </div>
    <div class="grid cols4" style="margin-bottom:16px">
      <div class="card stat-card blue"><div class="label">全部事项</div><div class="num">${total}</div><div class="muted tiny">含已归档</div></div>
      <div class="card stat-card orange"><div class="label">处理中</div><div class="num">${c.doing}</div></div>
      <div class="card stat-card purple"><div class="label">测试中</div><div class="num">${c.testing}</div></div>
      <div class="card stat-card teal"><div class="label">待投产</div><div class="num">${c.touchan}</div></div>
    </div>
    <div class="grid cols4" style="margin-bottom:16px">
      <div class="card stat-card green"><div class="label">已完成</div><div class="num">${c.done}</div><div class="muted tiny">完成率 ${total ? Math.round(c.done / total * 100) : 0}%</div></div>
      <div class="card stat-card gray"><div class="label">已终止</div><div class="num">${c.terminated}</div></div>
      <div class="card stat-card red"><div class="label">已逾期</div><div class="num">${overdue}</div><div class="muted tiny">未归档且已过截止日</div></div>
      <div class="card stat-card blue"><div class="label">待办</div><div class="num">${c.todo}</div></div>
    </div>
    <div class="grid cols2" style="margin-bottom:16px">
      <div class="card">
        <div class="card-h">今日一览<span style="font-weight:400;margin-left:8px"><input type="date" id="ov-day" value="${overviewDate('Day')}" onchange="setOverviewDate('Day',this.value)" style="padding:2px 6px;font-size:12px"/></span></div>
        <div class="card-b">${overviewCardHtml(myTasks, parseDay(overviewDate('Day')), parseDay(overviewDate('Day')) + 86400e3, '今日')}</div>
      </div>
      <div class="card">
        <div class="card-h">本周一览<span style="font-weight:400;margin-left:8px"><input type="date" id="ov-week" value="${overviewDate('Week')}" onchange="setOverviewDate('Week',this.value)" style="padding:2px 6px;font-size:12px"/></span></div>
        <div class="card-b">${overviewCardHtml(myTasks, weekStart(parseDay(overviewDate('Week'))), weekStart(parseDay(overviewDate('Week'))) + 7 * 86400e3, '本周')}</div>
      </div>
    </div>
    <div class="grid cols2">
      <div class="card">
        <div class="card-h">事项状态分布</div>
        <div class="card-b">
          ${Object.keys(TASK_STATUS).map(k => `
          <div class="hbar">
            <div class="hbar-label">${TASK_STATUS[k]}</div>
            <div class="hbar-track"><i style="width:${total ? Math.round(c[k] / total * 100) : 0}%;background:${STATUS_COLORS[k]}"></i></div>
            <div class="hbar-num">${c[k]}</div>
          </div>`).join('')}
        </div>
      </div>
      <div class="card">
        <div class="card-h">${admin ? '各成员事项分布' : '我的事项分布'}</div>
        <div class="card-b">
          ${Object.keys(byMember).length ? Object.entries(byMember).sort((a, b) => b[1].total - a[1].total).map(([m, v]) => `
          <div class="hbar">
            <div class="hbar-label" title="${esc(m)}">${esc(m)}</div>
            <div class="hbar-track"><i style="width:${Math.round(v.total / maxMember * 100)}%"></i></div>
            <div class="hbar-num">${v.total}<span class="muted" style="font-weight:400">(${v.done})</span></div>
          </div>`).join('') : `<div class="empty">暂无数据</div>`}
          <div class="muted tiny" style="margin-top:6px">括号内为已完成数量</div>
        </div>
      </div>
      <div class="card">
        <div class="card-h">功能模块事项分布</div>
        <div class="card-b">
          ${Object.keys(byModule).length ? Object.entries(byModule).sort((a, b) => b[1] - a[1]).map(([m, n]) => `
          <div class="hbar">
            <div class="hbar-label" title="${esc(m)}">${esc(m)}</div>
            <div class="hbar-track"><i style="width:${Math.round(n / maxModule * 100)}%;background:#7c3aed"></i></div>
            <div class="hbar-num">${n}</div>
          </div>`).join('') : `<div class="empty">暂无数据</div>`}
        </div>
      </div>
      <div class="card">
        <div class="card-h">近 7 天完成趋势</div>
        <div class="card-b">${trendSvg}</div>
      </div>
      <div class="card">
        <div class="card-h">需求完成进度</div>
        <div class="card-b">
          <div style="font-size:32px;font-weight:700;color:var(--green);margin-bottom:6px">${rpct}%</div>
          <div class="bar green" style="margin-bottom:10px"><i style="width:${rpct}%"></i></div>
          <div class="muted tiny">共 ${rt} 个需求点，已完成 ${rd} 个</div>
        </div>
      </div>
    </div>`;
}

/* ============ 页面五：公告 ============ */
function renderFaq() {
  $('#topbar-actions').innerHTML = `
    <button class="btn primary" onclick="faqForm()">＋ 新增公告</button>
    <button class="btn" onclick="exportFaqs()">⬇ 导出 CSV</button>
    ${isAdmin() ? `<button class="btn" onclick="document.getElementById('faq-file').click()">⬆ 导入 CSV</button>
    <button class="btn link sm" onclick="downloadFaqTemplate()">下载导入模板</button>` : ''}
    <input type="file" id="faq-file" accept=".csv,text/csv" hidden onchange="onFaqFile(this)"/>`;
  const kwRaw = _ui.faqKw || '';
  $('#view').innerHTML = `
    <div class="filters">
      <input id="faq-kw" placeholder="🔍 搜索标题 / 内容…" style="width:240px" value="${esc(kwRaw)}" oninput="kwType('faq',this)" oncompositionstart="imeStart()" oncompositionend="kwApply('faq',this)"/>
      <span id="faq-count" class="muted tiny" style="align-self:center"></span>
      <button id="faq-clear" class="btn sm" onclick="clearFaqKw()" ${kwRaw ? '' : 'hidden'}>清空</button>
    </div>
    <div id="faq-results"></div>`;
  renderFaqResults();
}

/* 搜索时只刷新结果区，不重建筛选栏（保证输入法不被打断） */
function renderFaqResults() {
  const box = $('#faq-results');
  if (!box) return;
  const admin = typeof isAdmin === 'function' && isAdmin();
  const kwRaw = _ui.faqKw || '';
  const kw = kwRaw.toLowerCase();
  const list = S.faqs.filter(f => !kw || (f.q + ' ' + f.a).toLowerCase().includes(kw));
  const cnt = $('#faq-count');
  if (cnt) { cnt.textContent = kwRaw ? `匹配 ${list.length} / ${S.faqs.length} 条` : ''; cnt.hidden = !kwRaw; }
  const clr = $('#faq-clear');
  if (clr) clr.hidden = !kwRaw;
  box.innerHTML = `<div class="card">` + (list.length
    ? list.map(f => `
      <div class="faq-item" id="faq-${f.id}">
        <div class="faq-q" onclick="toggleFaq('${f.id}')">
          <span>📢</span><span>${esc(f.q)}</span><span class="arrow">›</span>
        </div>
        <div class="faq-a">${esc(f.a)}</div>
        <div style="padding:0 16px 12px;display:flex;align-items:center;justify-content:space-between">
          <span class="muted tiny">最后编辑：${f.updatedAt ? fmtDateTime(f.updatedAt) : '—'}</span>
          <span>
            <button class="btn sm" onclick="faqForm('${f.id}')">编辑</button>
            ${admin ? `<button class="btn sm danger" onclick="delFaq('${f.id}')">删除</button>` : ''}
          </span>
        </div>
      </div>`).join('')
    : `<div class="empty"><div class="big">📢</div>${kwRaw ? '没有匹配的公告' : '暂无公告，点击右上角「新增公告」开始'}</div>`) + `</div>`;
}

function clearFaqKw() {
  _ui.faqKw = '';
  saveUi();
  const inp = $('#faq-kw');
  if (inp) inp.value = '';
  renderFaqResults();
}

function setFaqKw(v) {
  _ui.faqKw = v;
  saveUi();
  renderFaqResults();
}

function toggleFaq(id) {
  document.getElementById('faq-' + id).classList.toggle('open');
}

function faqForm(id) {
  const f = id ? S.faqs.find(x => x.id === id) : null;
  openModal(f ? '编辑公告' : '新增公告', `
    <div class="field"><label>标题 *</label><input id="ff-q" value="${esc(f?.q || '')}" placeholder="例如：系统升级通知"/></div>
    <div class="field"><label>内容 *</label><textarea id="ff-a" style="min-height:120px" placeholder="请输入公告内容">${esc(f?.a || '')}</textarea></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveFaq('${id || ''}')">保存</button>
  `);
}

function saveFaq(id) {
  const q = $('#ff-q').value.trim(), a = $('#ff-a').value.trim();
  if (!q || !a) { toast('标题和内容都需要填写'); return; }
  if (id) {
    Object.assign(S.faqs.find(x => x.id === id), { q, a, updatedAt: Date.now() });
    addNotify('faq', `公告已更新：「${q}」`);
    toast('公告已更新');
  } else {
    S.faqs.unshift({ id: uid('f'), q, a, updatedAt: Date.now() });
    addNotify('faq', `新公告：「${q}」`);
    toast('公告已新增');
  }
  persist(); closeModal(); renderFaq();
}

function delFaq(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可删除公告'); return; }
  const f = S.faqs.find(x => x.id === id);
  openModal('删除公告', `<p>确定删除公告「<b>${esc(f.q)}</b>」吗？</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelFaq('${id}')">确认删除</button>`);
}
function doDelFaq(id) {
  S.faqs = S.faqs.filter(f => f.id !== id);
  persist(); closeModal(); toast('已删除'); renderFaq();
}

/* ---------- 公告：CSV 导出导入（列名：标题/内容；兼容旧「问题/回答」表头） ---------- */
const FAQ_CSV_HEAD = ['标题', '内容'];
const FAQ_HEAD_ALIAS = {
  q: ['标题', '问题', '常见问题', 'title', 'question'],
  a: ['内容', '回答', '答案', '说明', 'content', 'answer']
};
function pickFaq(obj, field) {
  const aliases = FAQ_HEAD_ALIAS[field] || [];
  const keys = Object.keys(obj);
  for (const alias of aliases) {
    const hit = keys.find(k => k.toLowerCase() === alias.toLowerCase());
    if (hit !== undefined && obj[hit] !== '') return obj[hit];
  }
  return '';
}

function exportFaqs() {
  if (!S.faqs.length) { toast('当前没有可导出的公告'); return; }
  const rows = S.faqs.map(f => [f.q, f.a]);
  downloadCSV(`公告_${fmtDate(Date.now())}.csv`, toCSV(FAQ_CSV_HEAD, rows));
  toast(`已导出 ${S.faqs.length} 条公告`);
}

function downloadFaqTemplate() {
  downloadCSV('公告导入模板.csv', toCSV(FAQ_CSV_HEAD,
    [['示例：系统升级通知', '本周六 22:00 系统升级，期间服务暂停 30 分钟。']]));
  toast('模板已下载，按表头填写后导入即可');
}

function onFaqFile(input) {
  if (!canImport()) { input.value = ''; return; }
  const file = input.files && input.files[0];
  if (!file) return;
  readFileText(file, text => {
    input.value = '';
    const rows = parseCSV(text);
    if (rows.length < 2) { toast('CSV 内容为空或缺少表头行'); return; }
    const objs = csvToObjects(rows);
    const items = [], skipped = [];
    objs.forEach((o, i) => {
      const q = pickFaq(o, 'q').trim();
      const a = pickFaq(o, 'a').trim();
      if (!q || !a) { skipped.push(`第 ${i + 2} 行：标题和内容都需填写`); return; }
      const exist = S.faqs.find(f => f.q === q);
      items.push({ id: exist ? exist.id : uid('f'), q, a, _update: !!exist });
    });
    if (!items.length) { toast('未识别到有效数据，请确认表头列名为「标题」「内容」'); return; }
    const updateCount = items.filter(x => x._update).length;
    _pendingImport = { kind: 'faqs', items };
    showImportPreview('导入公告', items, [
      ['q', '标题'],
      ['a', '内容'],
      ['_update', '方式', v => v ? '更新已有' : '新增']
    ], skipped.concat(updateCount ? [`其中 ${updateCount} 条标题已存在，导入后将更新其内容`] : []));
  });
}

/* ============ 页面：灵活表单 ============
   超级用户新建表单模板（文本框/下拉框/复选框自由组合）；
   成员进入模板目录「新增记录」填写并提交；记录可编辑可删除；
   模板被关闭后不能再新增记录；记录支持导出 CSV。 */
let _formViewId = null;   // 当前打开的表单目录（界面态）
let _formDraft = null;    // 模板编辑器中的字段草稿

const FORM_TYPE_TEXT = { text: '📝 文本框', number: '🔢 数字', date: '📅 日期', select: '🔽 下拉框', checkbox: '☑ 复选框', radio: '🔘 单选框' };

function renderForms() {
  if (_formViewId) { renderFormDetail(_formViewId); return; }
  const admin = typeof isAdmin === 'function' && isAdmin();
  $('#topbar-actions').innerHTML = admin ? `<button class="btn primary" onclick="formTemplateForm()">＋ 新建表单模板</button>` : '';
  const list = [...(S.forms || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  $('#view').innerHTML = `
    <div class="muted tiny" style="margin-bottom:14px">每个表单模板是一个独立目录：超级用户设计模板字段，成员进入后填写记录；模板关闭后不能再新增记录，已有记录仍可查看。</div>
    <div class="card">
      ${list.length ? `<div class="table-wrap"><table>
        <thead><tr><th>表单模板</th><th style="width:70px">字段</th><th style="width:70px">记录</th><th style="width:80px">状态</th><th style="width:90px">创建人</th><th style="width:110px">创建时间</th><th style="width:270px">操作</th></tr></thead>
        <tbody>${list.map(f => {
    return `<tr>
          <td><div style="font-weight:600"><a class="doc-link" href="javascript:void(0)" onclick="openForm('${f.id}')">🧾 ${esc(f.title)}</a></div>
              ${f.desc ? `<div class="muted tiny" style="margin-top:3px">${esc(f.desc)}</div>` : ''}</td>
          <td>${f.fields.length}</td>
          <td>${f.records.length}</td>
          <td>${f.status === 'closed'
      ? `<span class="tag" style="background:#e5e7eb;color:#6b7280">已关闭</span>`
      : `<span class="tag" style="background:#dcfce7;color:#16a34a">开放中</span>`}</td>
          <td class="muted tiny">${esc(f.createdBy || '—')}</td>
          <td class="muted tiny">${f.createdAt ? fmtDateTime(f.createdAt) : '—'}</td>
          <td><button class="btn sm primary" onclick="openForm('${f.id}')">进入</button>
              ${admin ? `<button class="btn sm" onclick="formTemplateForm('${f.id}')">编辑</button>
              <button class="btn sm" title="复制字段设计，记录为空" onclick="copyFormTemplate('${f.id}')">复制</button>
              <button class="btn sm danger" onclick="delForm('${f.id}')">删除</button>` : ''}</td>
        </tr>`;
  }).join('')}</tbody>
      </table></div>` : `<div class="empty"><div class="big">🧾</div>${admin ? '暂无表单模板，点击右上角「新建表单模板」开始' : '暂无表单模板'}</div>`}
    </div>`;
}

function openForm(id) { _formViewId = id; renderForms(); }
function closeForm() { _formViewId = null; renderForms(); }

/* ---------- 表单模板：新建 / 编辑（字段设计器） ---------- */
function formTemplateForm(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可维护表单模板'); return; }
  const f = id ? (S.forms || []).find(x => x.id === id) : null;
  _formDraft = f ? JSON.parse(JSON.stringify(f.fields)) : [];
  _formEditors = f ? [...(f.editors || [])] : [];
  openModal(f ? '编辑表单模板' : '新建表单模板', `
    <div class="field"><label>表单标题 *</label><input id="fmf-title" value="${esc(f?.title || '')}" placeholder="如：生产发布申请"/></div>
    <div class="field"><label>说明</label><input id="fmf-desc" value="${esc(f?.desc || '')}" placeholder="表单用途说明（可选）"/></div>
    <div class="field"><label>字段设计（文本框 / 数字 / 日期 / 下拉框 / 单选框 / 复选框自由组合）</label>
      <div id="form-fields"></div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn sm" onclick="draftAddField('text')">＋ 文本框</button>
        <button class="btn sm" onclick="draftAddField('number')">＋ 数字</button>
        <button class="btn sm" onclick="draftAddField('date')">＋ 日期</button>
        <button class="btn sm" onclick="draftAddField('select')">＋ 下拉框</button>
        <button class="btn sm" onclick="draftAddField('radio')">＋ 单选框</button>
        <button class="btn sm" onclick="draftAddField('checkbox')">＋ 复选框</button>
      </div>
      <div class="muted tiny" style="margin-top:6px">下拉框 / 单选框 / 复选框的多个选项用「、」分隔；数字字段只允许输入数字（支持小数）；日期字段通过日历选择</div>
    </div>
    <div class="field"><label>指定记录编辑用户（勾选后可编辑该表单内所有记录）</label>
      <div class="ck-list" style="gap:10px 24px">
        ${userNames().map(m => `<label class="ck-item"><input type="checkbox" value="${esc(m)}" ${_formEditors.includes(m) ? 'checked' : ''} onchange="toggleFormEditor('${esc(m)}',this.checked)"/><span>${esc(m)}</span></label>`).join('') || '<span class="muted tiny">暂无其他用户</span>'}
      </div>
      <div class="muted tiny" style="margin-top:6px">不勾选时，用户只能编辑自己提交的记录；超级用户始终可编辑全部记录</div>
    </div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveFormTemplate('${id || ''}')">保存模板</button>
  `, true);
  renderFormDraft();
}

/* ============ 表单模板编辑器暂存 ============ */
let _formEditors = []; // 指定可编辑全部记录的用户名列表

function toggleFormEditor(name, on) {
  if (on && !_formEditors.includes(name)) _formEditors.push(name);
  if (!on) _formEditors = _formEditors.filter(x => x !== name);
}

function renderFormDraft() {
  const box = $('#form-fields');
  if (!box) return;
  box.innerHTML = _formDraft.length ? _formDraft.map((fd, i) => `
    <div class="draft-field">
      <div class="draft-row">
        <span class="type-badge">${FORM_TYPE_TEXT[fd.type] || fd.type}</span>
        <input class="draft-label" value="${esc(fd.label || '')}" placeholder="字段名称，如：发布说明" oninput="draftSetField(${i},'label',this.value)"/>
        ${i > 0 ? `<button class="btn sm" title="上移" onclick="draftMove(${i},-1)">↑</button>` : ''}
        ${i < _formDraft.length - 1 ? `<button class="btn sm" title="下移" onclick="draftMove(${i},1)">↓</button>` : ''}
        <button class="btn sm danger" onclick="draftDelField(${i})">删除</button>
      </div>
      ${['select', 'radio', 'checkbox'].includes(fd.type) ? `<div class="draft-row" style="margin-top:6px">
        <input style="flex:1" value="${esc((fd.options || []).join('、'))}" placeholder="选项1、选项2、选项3…" oninput="draftSetField(${i},'optionsStr',this.value)"/>
      </div>` : ''}
    </div>`).join('') : `<div class="muted tiny" style="padding:6px 0">还没有字段，点击下方按钮添加：文本框（多行输入）、数字（只允许数字）、下拉框（单选）、单选框（单选平铺）、复选框（多选）</div>`;
}

function draftAddField(type) {
  _formDraft.push({ id: uid('fl'), type, label: '', options: [] });
  renderFormDraft();
  const inputs = document.querySelectorAll('#form-fields .draft-label');
  if (inputs.length) inputs[inputs.length - 1].focus();
}
function draftDelField(i) { _formDraft.splice(i, 1); renderFormDraft(); }
function draftMove(i, d) {
  const j = i + d;
  if (j < 0 || j >= _formDraft.length) return;
  [_formDraft[i], _formDraft[j]] = [_formDraft[j], _formDraft[i]];
  renderFormDraft();
}
function draftSetField(i, key, v) {
  if (!_formDraft[i]) return;
  if (key === 'label') _formDraft[i].label = v;
  else if (key === 'optionsStr') _formDraft[i].options = v.split(/[、,，]/).map(s => s.trim()).filter(Boolean);
}

function saveFormTemplate(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可维护表单模板'); return; }
  const title = $('#fmf-title').value.trim();
  if (!title) { toast('请填写表单标题'); return; }
  if ((S.forms || []).some(f => f.title === title && f.id !== id)) { toast('已存在同名表单模板'); return; }
  // 校验字段：名称必填；下拉/复选框至少 1 个选项
  for (let i = 0; i < _formDraft.length; i++) {
    const fd = _formDraft[i];
    if (!fd.label.trim()) { toast(`第 ${i + 1} 个字段还没有填写名称`); return; }
    if ((fd.type === 'select' || fd.type === 'radio' || fd.type === 'checkbox') && !(fd.options || []).length) { toast(`字段「${fd.label}」至少需要 1 个选项`); return; }
  }
  const fields = _formDraft.map(fd => ({
    id: fd.id, type: fd.type, label: fd.label.trim(), options: (fd.options || []).slice()
  }));
  const editors = _formEditors.slice();
  const desc = $('#fmf-desc').value.trim();
  if (id) {
    const f = S.forms.find(x => x.id === id);
    Object.assign(f, { title, desc, fields, editors });
    toast('表单模板已更新');
  } else {
    const f = {
      id: uid('fm'), title, desc, fields, editors,
      status: 'open',
      createdBy: (currentUser() || {}).username || '',
      createdAt: Date.now(),
      records: []
    };
    S.forms.unshift(f);
    _formViewId = f.id;
    addNotify('status', `新表单模板「${title}」已发布，可前往「灵活表单」填写`);
    toast('表单模板已创建，可进入目录开始填写记录');
  }
  _formDraft = null;
  persist(); closeModal(); renderForms();
}

function delForm(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可删除表单模板'); return; }
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) return;
  openModal('删除表单模板', `<p>确定删除表单模板「<b>${esc(f.title)}</b>」吗？其下 <b>${f.records.length}</b> 条填写记录将一并删除，此操作不可恢复。</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelForm('${id}')">确认删除</button>`);
}
function doDelForm(id) {
  S.forms = S.forms.filter(x => x.id !== id);
  if (_formViewId === id) _formViewId = null;
  persist(); closeModal(); toast('已删除'); renderForms();
}

/* ---------- 关闭后的表单归档到「资料文件」（类型：表单，只读快照） ---------- */
function archiveFormToDocs(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可归档表单'); return; }
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) return;
  if (f.status !== 'closed') { toast('请先关闭表单，再保存到资料文件'); return; }
  const exist = (S.docs || []).find(d => d.type === 'form' && d.formId === id);
  openModal('保存到资料文件', `
    <p>将表单「<b>${esc(f.title)}</b>」及其 <b>${f.records.length}</b> 条填写记录保存到「资料文件」？</p>
    <p class="muted tiny" style="margin-bottom:0">保存后生成类型为「表单」的资料：传统表格只读展示，可导出 CSV、可删除${exist ? '；此前已归档过，本次保存将更新该快照' : ''}。</p>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="doArchiveFormToDocs('${id}')">确认保存</button>
  `);
}

function doArchiveFormToDocs(id) {
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) return;
  if (f.status !== 'closed') { toast('表单未处于关闭状态'); return; }
  const data = {
    title: f.title,
    desc: f.desc || '',
    fields: JSON.parse(JSON.stringify(f.fields || [])),
    records: JSON.parse(JSON.stringify(f.records || []))
  };
  const exist = S.docs.find(d => d.type === 'form' && d.formId === id);
  if (exist) {
    Object.assign(exist, { name: `表单：${f.title}`, formData: data, updatedAt: Date.now() });
    toast('资料文件中的表单快照已更新');
  } else {
    S.docs.unshift({
      id: uid('d'), name: `表单：${f.title}`, type: 'form', formId: id, url: '',
      formData: data, createdAt: Date.now(), createdBy: (currentUser() || {}).username || ''
    });
    toast('已保存到资料文件');
  }
  persist(); closeModal(); renderFormDetail(id);
}

/* ---------- 表单模板状态：关闭 / 开启 ---------- */
function setFormStatus(id, status) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可更改模板状态'); return; }
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) return;
  const wasClosed = f.status === 'closed';
  f.status = status;
  persist();
  if (status === 'closed') addNotify('status', `表单「${f.title}」已关闭，不再接受新的填写记录`);
  else if (wasClosed) addNotify('status', `表单「${f.title}」已重新开放，可以继续填写记录了`);
  toast(status === 'closed' ? '模板已关闭，成员不能再新增记录' : '模板已重新开放');
  renderForms();
}

/* ---------- 复制表单模板（仅字段设计，不含记录） ---------- */
function copyFormTemplate(id) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可维护表单模板'); return; }
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) return;
  let title = f.title + '（副本）';
  let n = 2;
  while ((S.forms || []).some(x => x.title === title)) title = `${f.title}（副本${n++}）`;
  const copy = {
    id: uid('fm'),
    title,
    desc: f.desc || '',
    status: 'open',
    createdBy: (currentUser() || {}).username || '',
    createdAt: Date.now(),
    fields: JSON.parse(JSON.stringify(f.fields || [])),
    records: []
  };
  S.forms.unshift(copy);
  persist();
  toast(`已复制为「${title}」，记录为空，可继续编辑模板`);
  renderForms();
}

/* ---------- 表单目录详情：记录列表 ---------- */
function renderFormDetail(id) {
  const f = (S.forms || []).find(x => x.id === id);
  if (!f) { _formViewId = null; renderForms(); return; }
  const admin = typeof isAdmin === 'function' && isAdmin();
  const me = (currentUser() || {}).username || '';
  const closed = f.status === 'closed';
  $('#topbar-actions').innerHTML = `
    <button class="btn" onclick="closeForm()">⬅ 返回</button>
    ${closed ? '' : `<button class="btn primary" onclick="formRecordForm('${f.id}')">＋ 新增记录</button>`}
    <button class="btn" onclick="exportFormRecords('${f.id}')">⬇ 导出记录 CSV</button>
    ${closed ? '' : (isAdmin() ? `<button class="btn" onclick="openFormImport('${f.id}')">⬆ 导入记录 CSV</button>` : '')}
    ${closed && admin ? `<button class="btn" onclick="archiveFormToDocs('${f.id}')">📁 保存到资料文件</button>` : ''}
    ${admin ? `<button class="btn" onclick="formTemplateForm('${f.id}')">编辑模板</button>
    <button class="btn" onclick="setFormStatus('${f.id}','${closed ? 'open' : 'closed'}')">${closed ? '🔓 重新开放' : '🔒 关闭模板'}</button>
    <button class="btn danger" onclick="delForm('${f.id}')">🗑 删除目录</button>` : ''}`;
  const records = [...f.records].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const head = f.fields.map(fd => `<th>${esc(fd.label)}</th>`).join('');
  const rows = records.map(r => {
    const canEdit = admin || r.createdBy === me || (f.editors || []).includes(me);
    const tds = f.fields.map(fd => {
      const v = r.values[fd.id];
      const text = fd.type === 'checkbox' ? (Array.isArray(v) ? v.join('、') : '') : (v === 0 ? '0' : (v ?? ''));
      return `<td>${String(text) !== '' ? cellTextHtml(text) : '<span class="muted">—</span>'}</td>`;
    }).join('');
    return `<tr>
      ${tds}
      <td class="muted tiny">${esc(r.createdBy || '—')}</td>
      <td class="muted tiny">${r.createdAt ? fmtDateTime(r.createdAt) : '—'}</td>
      <td>${canEdit ? `<button class="btn sm" onclick="formRecordForm('${f.id}','${r.id}')">编辑</button>
      <button class="btn sm danger" onclick="delFormRecord('${f.id}','${r.id}')">删除</button>` : '<span class="muted tiny">—</span>'}</td>
    </tr>`;
  }).join('');
  $('#view').innerHTML = `
    <div class="card" style="margin-bottom:16px;padding:16px 18px">
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <span style="font-size:22px">🧾</span>
        <div style="font-weight:600;font-size:16px">${esc(f.title)}</div>
        ${closed ? `<span class="tag" style="background:#e5e7eb;color:#6b7280">已关闭</span>` : `<span class="tag" style="background:#dcfce7;color:#16a34a">开放中</span>`}
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px">
        <span class="chip">🧩 ${f.fields.length} 个字段</span>
        <span class="chip">🗂 ${f.records.length} 条记录</span>
        <span class="chip">👤 ${esc(f.createdBy || '—')}</span>
      </div>
      ${f.desc ? `<div class="muted tiny" style="margin-top:10px">${esc(f.desc)}</div>` : ''}
      ${closed ? `<div class="tiny" style="margin-top:10px;color:var(--red)">该表单已关闭，不能再新增填写记录。</div>` : ''}
    </div>
    <div class="card">
      ${records.length ? `<div class="table-wrap"><table>
        <thead><tr>${head}<th style="width:90px">提交人</th><th style="width:110px">提交时间</th><th style="width:120px">操作</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : `<div class="empty"><div class="big">🗂</div>${closed ? '该表单关闭前没有填写记录' : '还没有填写记录，点击右上角「新增记录」开始'}</div>`}
    </div>`;
}

/* ---------- 记录：新增 / 编辑填写 ---------- */
function formRecordForm(formId, recId) {
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  const rec = recId ? f.records.find(r => r.id === recId) : null;
  if (!rec && f.status === 'closed') { toast('该表单已关闭，不能再新增记录'); return; }
  // 编辑记录权限：超级用户 / 提交人本人 / 模板指定的编辑用户
  if (rec) {
    const me = (currentUser() || {}).username || '';
    const allowed = isAdmin() || rec.createdBy === me || (f.editors || []).includes(me);
    if (!allowed) { toast('没有编辑该记录的权限'); return; }
  }
  const body = f.fields.map(fd => {
    const v = rec ? rec.values[fd.id] : undefined;
    if (fd.type === 'text') {
      return `<div class="field"><label>${esc(fd.label)}</label><textarea id="rv-${fd.id}" class="form-ta" rows="2" placeholder="请输入…">${esc(rec ? (v || '') : '')}</textarea></div>`;
    }
    if (fd.type === 'number') {
      return `<div class="field"><label>${esc(fd.label)}</label><input id="rv-${fd.id}" type="text" inputmode="decimal" value="${v === 0 || v ? esc(v) : ''}" placeholder="只能输入数字，支持小数" oninput="this.value=this.value.replace(/[^0-9.]/g,'').replace(/(\\..*)\\./g,'$1')"/></div>`;
    }
    if (fd.type === 'date') {
      return `<div class="field"><label>${esc(fd.label)}</label><input id="rv-${fd.id}" type="date" value="${esc(v || '')}"/></div>`;
    }
    if (fd.type === 'select') {
      return `<div class="field"><label>${esc(fd.label)}</label><select id="rv-${fd.id}">
        <option value="">未选择</option>
        ${fd.options.map(o => `<option value="${esc(o)}" ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}
      </select></div>`;
    }
    if (fd.type === 'radio') {
      // 单选框：原生 radio 平铺（含「未选择」可取消已选）
      const opts = fd.options || [];
      return `<div class="field"><label>${esc(fd.label)}（单选）</label>
      <div class="ck-list" id="rv-${fd.id}">
        <label class="ck-item"><input type="radio" name="rv-${fd.id}" value="" ${!v ? 'checked' : ''}/><span>未选择</span></label>
        ${opts.map(o => `<label class="ck-item"><input type="radio" name="rv-${fd.id}" value="${esc(o)}" ${v === o ? 'checked' : ''}/><span>${esc(o)}</span></label>`).join('') || '<span class="muted tiny">该字段未配置选项</span>'}
      </div></div>`;
    }
    // checkbox：多选（原生复选框 + 文字，直接勾选）
    const picked = Array.isArray(v) ? v : [];
    return `<div class="field"><label>${esc(fd.label)}（可多选）</label>
      <div class="ck-list" id="rv-${fd.id}">
        ${fd.options.map(o => `<label class="ck-item"><input type="checkbox" value="${esc(o)}" ${picked.includes(o) ? 'checked' : ''}/><span>${esc(o)}</span></label>`).join('') || '<span class="muted tiny">该字段未配置选项</span>'}
      </div></div>`;
  }).join('');
  openModal(rec ? `编辑记录（${esc(f.title)}）` : `新增记录（${esc(f.title)}）`, body || '<p class="muted">该模板还没有字段，请先由超级用户编辑模板。</p>', `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveFormRecord('${formId}','${recId || ''}')">提交</button>
  `, true);
}

function saveFormRecord(formId, recId) {
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  const rec = recId ? f.records.find(r => r.id === recId) : null;
  if (!rec && f.status === 'closed') { toast('该表单已关闭，不能再新增记录'); return; }
  const values = {};
  f.fields.forEach(fd => {
    if (fd.type === 'checkbox') {
      values[fd.id] = [...document.querySelectorAll(`#rv-${fd.id} input[type=checkbox]:checked`)].map(i => i.value);
    } else if (fd.type === 'radio') {
      const rd = document.querySelector(`#rv-${fd.id} input[type=radio]:checked`);
      values[fd.id] = rd ? rd.value : '';
    } else if (fd.type === 'select') {
      values[fd.id] = ($('#rv-' + fd.id) || {}).value || '';
    } else if (fd.type === 'number') {
      const raw = String(($('#rv-' + fd.id) || {}).value || '').replace(/[^0-9.]/g, '');
      values[fd.id] = raw === '' || isNaN(parseFloat(raw)) ? '' : parseFloat(raw);
    } else if (fd.type === 'date') {
      values[fd.id] = ($('#rv-' + fd.id) || {}).value || '';
    } else {
      values[fd.id] = ($('#rv-' + fd.id) || {}).value?.trim() || '';
    }
  });
  if (rec) {
    Object.assign(rec, { values, updatedAt: Date.now() });
    toast('记录已更新');
  } else {
    f.records.push({ id: uid('fr'), values, createdBy: (currentUser() || {}).username || '', createdAt: Date.now(), updatedAt: Date.now() });
    toast('记录已提交');
  }
  persist(); closeModal(); renderFormDetail(formId);
}

function delFormRecord(formId, recId) {
  const f = (S.forms || []).find(x => x.id === formId);
  const rec = f && f.records.find(r => r.id === recId);
  if (!rec) return;
  const admin = typeof isAdmin === 'function' && isAdmin();
  const me = (currentUser() || {}).username || '';
  if (!admin && rec.createdBy !== me && !(f.editors || []).includes(me)) { toast('只能删除自己提交的记录'); return; }
  openModal('删除记录', `<p>确定删除这条填写记录吗？（提交人：${esc(rec.createdBy || '—')}）</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelFormRecord('${formId}','${recId}')">确认删除</button>`);
}
function doDelFormRecord(formId, recId) {
  const f = (S.forms || []).find(x => x.id === formId);
  if (f) f.records = f.records.filter(r => r.id !== recId);
  persist(); closeModal(); toast('已删除'); if (f) renderFormDetail(formId); else renderForms();
}

/* ---------- 记录导出 CSV ---------- */
function exportFormRecords(formId) {
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  if (!f.records.length) { toast('该表单还没有填写记录'); return; }
  const head = f.fields.map(fd => fd.label).concat(['提交人', '提交时间']);
  const rows = [...f.records].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map(r =>
    f.fields.map(fd => {
      const v = r.values[fd.id];
      return fd.type === 'checkbox' ? (Array.isArray(v) ? v.join('、') : '') : (v === 0 ? '0' : (v || ''));
    }).concat([r.createdBy || '', r.createdAt ? fmtDateTime(r.createdAt) : ''])
  );
  downloadCSV(`${sanitizeFileName2(f.title)}_记录_${fmtDate(Date.now())}.csv`, toCSV(head, rows));
  toast(`已导出 ${f.records.length} 条记录`);
}

function sanitizeFileName2(n) {
  return String(n || '').replace(/[\\/:*?"<>|]/g, '_');
}

/* ---------- 记录表格：超过 50 字的单元格折叠，点击「展开」显示全部 ---------- */
const CELL_MAX = 50;
function cellTextHtml(text) {
  const s = String(text ?? '');
  if (s.length <= CELL_MAX) return esc(s);
  return `<span class="cell-short">${esc(s.slice(0, CELL_MAX))}…</span><a class="cell-toggle" href="javascript:void(0)" onclick="toggleCellText(this)">展开</a><span class="cell-full" hidden>${esc(s)}</span>`;
}
function toggleCellText(a) {
  const td = a.parentElement;
  const short = td.querySelector('.cell-short');
  const full = td.querySelector('.cell-full');
  const expand = full.hidden;
  if (short) short.hidden = expand;
  full.hidden = !expand;
  a.textContent = expand ? '收起' : '展开';
}

/* ---------- 记录：导入 CSV ---------- */
function openFormImport(formId) {
  if (!canImport()) return;
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  if (f.status === 'closed') { toast('该表单已关闭，不能再导入记录'); return; }
  openModal(`导入记录（${esc(f.title)}）`, `
    <div class="muted tiny">CSV 第一行为表头，列名与模板字段名称一致即可；复选框的多个选项用「、」分隔；数字列填写数字。导入的记录将追加到该表单下。</div>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <button class="btn" onclick="downloadFormRecordTemplate('${f.id}')">📥 下载导入模板</button>
      <button class="btn primary" onclick="document.getElementById('form-import-file').click()">⬆ 选择 CSV 文件</button>
      <input type="file" id="form-import-file" accept=".csv,text/csv" hidden onchange="onFormRecordFile(this,'${f.id}')"/>
    </div>
  `, `<button class="btn" onclick="closeModal()">关闭</button>`);
}

function downloadFormRecordTemplate(formId) {
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  const head = f.fields.map(fd => fd.label);
  const sample = f.fields.map(fd => {
    if (fd.type === 'checkbox') return (fd.options || []).slice(0, 2).join('、');
    if (fd.type === 'number') return '1';
    if (fd.type === 'date') return fmtDate(Date.now());
    if (fd.type === 'select' || fd.type === 'radio') return (fd.options || [])[0] || '';
    return '示例内容';
  });
  downloadCSV(`${sanitizeFileName2(f.title)}_导入模板.csv`, toCSV(head.length ? head : ['字段1'], [sample.length ? sample : ['示例内容']]));
  toast('模板已下载，按列填写后导入');
}

/* 按字段类型转换 CSV 单元格值 */
function formFieldValue(fd, raw) {
  const s = String(raw ?? '').trim();
  if (fd.type === 'checkbox') return s ? s.split(/[、,，;；]/).map(x => x.trim()).filter(Boolean) : [];
  if (fd.type === 'number') {
    const n = parseFloat(s.replace(/[^0-9.\-]/g, ''));
    return isNaN(n) ? '' : n;
  }
  return s;
}

function onFormRecordFile(input, formId) {
  if (!canImport()) { input.value = ''; return; }
  const f = (S.forms || []).find(x => x.id === formId);
  if (!f) return;
  if (f.status === 'closed') { toast('该表单已关闭，不能再导入记录'); input.value = ''; return; }
  const file = input.files && input.files[0];
  if (!file) return;
  readFileText(file, text => {
    input.value = '';
    const rows = parseCSV(text);
    if (rows.length < 2) { toast('CSV 内容为空或缺少表头行'); return; }
    const objs = csvToObjects(rows);
    const items = [], skipped = [];
    objs.forEach((o, i) => {
      const values = {};
      let has = false;
      f.fields.forEach(fd => {
        const key = Object.keys(o).find(k => k.trim() === fd.label);
        const v = formFieldValue(fd, key !== undefined ? o[key] : '');
        if (Array.isArray(v) ? v.length : (v !== '' && v !== undefined && v !== null)) has = true;
        values[fd.id] = v;
      });
      if (!has) { skipped.push(`第 ${i + 2} 行：所有字段均为空，已跳过`); return; }
      // 平铺一份供预览表格读取，values 供保存使用
      items.push(Object.assign({}, values, { values }));
    });
    if (!items.length) { toast('未识别到有效数据，请确认列名与模板字段名称一致'); return; }
    _pendingImport = { kind: 'formRecords', formId, items };
    const cols = f.fields.slice(0, 4).map(fd => [
      fd.id, esc(fd.label),
      v => esc(Array.isArray(v) ? v.join('、') : (v === 0 ? '0' : (v ?? '')))
    ]);
    showImportPreview(`导入记录（${esc(f.title)}）`, items, cols, skipped);
  });
}

/* ============ 页面六：参数设置 ============ */
const OPT_META = {
  categories: { title: '🏷 问题分类', desc: '事项清单中「问题分类」下拉框的选项', field: 'category' },
  contacts: { title: '🙋 需求联系人', desc: '事项清单中「需求联系人」下拉框的选项', field: 'contact' }
};

function optionUsage(key, value) {
  const field = OPT_META[key].field;
  return S.tasks.filter(t => t[field] === value).length;
}

function renderSettings() {
  $('#topbar-actions').innerHTML = '';
  const admin = typeof isAdmin === 'function' && isAdmin();
  $('#view').innerHTML = `
    <div class="muted tiny" style="margin-bottom:14px">${admin ? '在这里维护各类下拉框选项，修改后立即生效。删除选项不会影响已填写该值的事项。' : '仅超级用户可修改参数设置，当前为只读查看。'}</div>
    ${Object.keys(OPT_META).map(k => optCard(k, admin)).join('')}
    ${projectModuleCard(admin)}
    ${archiveChecksCard(admin)}
    ${trackPresetCard(admin)}
  `;
}

/* ---------- 归档确认勾选项维护 ---------- */
function archiveChecksCard(admin) {
  const list = archiveCheckList();
  const min = archiveChecksMin();
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-h"><span>✅ 归档确认勾选项</span><span class="muted tiny" style="font-weight:400">${list.length} 项 · 最少勾选 ${min} 项</span></div>
    <div class="card-b">
      <div class="muted tiny" style="margin-bottom:10px">事项标记「已完成」归档时弹窗中显示的确认勾选项。确认归档前必须至少勾选 ${min} 项，勾选的内容将作为跟踪记录写入事项。可在下方调整勾选项内容与最少勾选数量。</div>
      <div class="chips">
        ${list.length ? list.map((v, i) => `<span class="chip">☑ ${esc(v)}${admin ? `<button class="chip-x" title="删除" onclick="delArchiveCheck(${i})">×</button>` : ''}</span>`).join('') : '<span class="muted tiny">暂无勾选项（归档弹窗将不显示勾选）</span>'}
      </div>
      ${admin ? `<div class="add-row" style="max-width:480px">
        <input id="opt-archiveChecks" placeholder="输入新勾选项，回车即可添加" onkeydown="if(event.key==='Enter'){event.preventDefault();addArchiveCheck()}"/>
        <button class="btn primary" onclick="addArchiveCheck()">添加</button>
      </div>
      <div class="add-row" style="max-width:320px;margin-top:10px">
        <label class="muted tiny" style="white-space:nowrap;align-self:center">最少勾选数量</label>
        <input id="opt-arcMin" type="number" min="1" max="${Math.max(list.length, 1)}" value="${min}"/>
        <button class="btn" onclick="saveArcMin()">保存</button>
      </div>` : ''}
    </div>
  </div>`;
}

function addArchiveCheck() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const inp = $('#opt-archiveChecks');
  const v = (inp?.value || '').trim();
  if (!v) { toast('请输入勾选项内容'); inp && inp.focus(); return; }
  const list = S.options.archiveChecks = S.options.archiveChecks || [];
  if (list.includes(v)) { toast('该勾选项已存在'); return; }
  list.push(v);
  persist(); renderSettings(); toast('勾选项已添加');
}

function delArchiveCheck(i) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const list = S.options.archiveChecks || [];
  if (i < 0 || i >= list.length) return;
  list.splice(i, 1);
  // 最少勾选数不超过剩余项数
  if (archiveChecksMin() > Math.max(list.length, 1)) S.options.archiveChecksMin = Math.max(list.length, 1);
  persist(); renderSettings(); toast('勾选项已删除');
}

function saveArcMin() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const inp = $('#opt-arcMin');
  const n = Number(inp?.value);
  const max = Math.max(archiveCheckList().length, 1);
  if (!Number.isFinite(n) || n < 1) { toast('最少勾选数量至少为 1'); return; }
  if (n > max) { toast(`不能超过勾选项总数 ${max}`); return; }
  S.options.archiveChecksMin = n;
  persist(); renderSettings(); toast('最少勾选数量已保存');
}

/* ---------- 跟踪进度备选文本维护 ---------- */
function trackPresetCard(admin) {
  const list = trackPresetList();
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-h"><span>📝 跟踪进度备选文本</span><span class="muted tiny" style="font-weight:400">${list.length} 项</span></div>
    <div class="card-b">
      <div class="muted tiny" style="margin-bottom:10px">事项编辑中添加进度跟踪时，可从下方备选文本中选择并自动填入输入框；也可直接手动填写。</div>
      <div class="chips">
        ${list.length ? list.map((v, i) => `<span class="chip">📄 ${esc(v)}${admin ? `<button class="chip-x" title="删除" onclick="delTrackPreset(${i})">×</button>` : ''}</span>`).join('') : '<span class="muted tiny">暂无备选文本</span>'}
      </div>
      ${admin ? `<div class="add-row" style="max-width:480px">
        <input id="opt-trackPreset" placeholder="输入备选文本，回车即可添加" onkeydown="if(event.key==='Enter'){event.preventDefault();addTrackPreset()}"/>
        <button class="btn primary" onclick="addTrackPreset()">添加</button>
      </div>` : ''}
    </div>
  </div>`;
}
function addTrackPreset() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const inp = $('#opt-trackPreset');
  const v = (inp?.value || '').trim();
  if (!v) { toast('请输入备选文本'); inp && inp.focus(); return; }
  const list = S.options.trackPresets = S.options.trackPresets || [];
  if (list.includes(v)) { toast('该备选文本已存在'); return; }
  list.push(v);
  persist(); renderSettings(); toast('备选文本已添加');
}
function delTrackPreset(i) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const list = S.options.trackPresets || [];
  if (i < 0 || i >= list.length) return;
  list.splice(i, 1);
  persist(); renderSettings(); toast('备选文本已删除');
}

/* ---------- 项目与关联功能模块（一并设置） ---------- */
function projectModuleCard(admin) {
  const pm = (S.options || {}).projectModules || {};
  const projects = S.options.projects || [];
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-h"><span>📁 项目（含关联功能模块）</span><span class="muted tiny" style="font-weight:400">${projects.length} 个项目</span></div>
    <div class="card-b">
      <div class="muted tiny" style="margin-bottom:10px">项目与关联功能模块在此一并维护：编辑事项/需求时选择项目后，「功能模块」下拉只显示关联的模块；未配置关联的项目显示全部功能模块。输入的模块名称会自动加入功能模块选项。</div>
      ${projects.length ? `<div class="table-wrap"><table>
        <thead><tr><th style="width:180px">项目</th><th>关联功能模块</th><th style="width:300px">添加模块</th>${admin ? '<th style="width:70px">操作</th>' : ''}</tr></thead>
        <tbody>
        ${projects.map((p, i) => {
    const linked = pm[p] || [];
    return `<tr>
          <td><div style="font-weight:600">📁 ${esc(p)}</div></td>
          <td><div class="chips">
            ${linked.length ? linked.map(m => `<span class="chip">📦 ${esc(m)}${admin ? `<button class="chip-x" title="取消关联" onclick="delProjectModule(${i},'${esc(m)}')">×</button>` : ''}</span>`).join('') : '<span class="muted tiny">未配置关联（编辑时显示全部功能模块）</span>'}
          </div></td>
          <td>${admin ? `<div class="add-row" style="max-width:none">
            <input id="pm-new-${i}" placeholder="输入模块名称，可多个（用 、 或 , 分隔）" style="min-width:180px"/>
            <button class="btn sm primary" onclick="addProjectModule(${i})">添加</button>
          </div>` : '<span class="muted tiny">—</span>'}</td>
          ${admin ? `<td><button class="btn sm danger" onclick="delSettingProject(${i})">删除</button></td>` : ''}
        </tr>`;
  }).join('')}
        </tbody>
      </table></div>` : '<div class="empty"><div class="big">📁</div>暂无项目，请在下方添加</div>'}
      ${admin ? `<div class="add-row" style="max-width:560px;margin-top:12px">
        <input id="pm-proj-name" placeholder="项目名称" style="min-width:140px"/>
        <input id="pm-proj-mods" placeholder="关联功能模块（可选，用 、 或 , 分隔）" style="min-width:200px"/>
        <button class="btn primary" onclick="addProjectNew()">新增项目</button>
      </div>` : ''}
    </div>
  </div>`;
}

/* 写入项目-模块关联（同时收录项目与模块选项）；返回是否新增了关联 */
function linkProjectModule(project, module) {
  const p = String(project || '').trim(), m = String(module || '').trim();
  if (!p || !m) return false;
  if (!(S.options.projects || []).includes(p)) (S.options.projects = S.options.projects || []).push(p);
  if (!(S.options.modules || []).includes(m)) (S.options.modules = S.options.modules || []).push(m);
  const pm = S.options.projectModules = S.options.projectModules || {};
  pm[p] = pm[p] || [];
  if (pm[p].includes(m)) return false;
  pm[p].push(m);
  return true;
}

function addProjectModule(i) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const p = (S.options.projects || [])[i];
  const inp = $('#pm-new-' + i);
  if (!p || !inp) return;
  const mods = inp.value.split(/[、,，;；]/).map(s => s.trim()).filter(Boolean);
  if (!mods.length) { toast('请输入模块名称'); inp.focus(); return; }
  let n = 0;
  mods.forEach(m => { if (linkProjectModule(p, m)) n++; });
  persist(); renderSettings();
  toast(n ? `已为「${p}」添加 ${n} 个关联模块` : '模块已关联，无新增');
}

/* 新增项目（可一并填写关联功能模块） */
function addProjectNew() {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const name = ($('#pm-proj-name')?.value || '').trim();
  if (!name) { toast('请输入项目名称'); return; }
  if ((S.options.projects || []).includes(name)) { toast('项目已存在'); return; }
  (S.options.projects = S.options.projects || []).push(name);
  const mods = ($('#pm-proj-mods')?.value || '').split(/[、,，;；]/).map(s => s.trim()).filter(Boolean);
  mods.forEach(m => linkProjectModule(name, m));
  persist(); renderSettings(); toast(`项目「${name}」已新增${mods.length ? `，关联 ${mods.length} 个模块` : ''}`);
}

function delProjectModule(i, m) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const p = (S.options.projects || [])[i];
  if (!p) return;
  const pm = S.options.projectModules || {};
  pm[p] = (pm[p] || []).filter(x => x !== m);
  persist(); renderSettings(); toast('已取消关联');
}

/* 删除项目（参数设置中维护）：移除项目选项及关联，不影响已有事项/需求的数据 */
function delSettingProject(i) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const p = (S.options.projects || [])[i];
  if (!p) return;
  openModal('删除项目', `<p>确定从参数设置中删除项目「<b>${esc(p)}</b>」及其功能模块关联吗？已有事项/需求数据不受影响。</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelSettingProject(${i})">确认删除</button>`);
}
function doDelSettingProject(i) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const p = (S.options.projects || [])[i];
  if (!p) return;
  S.options.projects.splice(i, 1);
  if (S.options.projectModules) delete S.options.projectModules[p];
  persist(); closeModal(); renderSettings(); toast(`项目「${p}」已删除`);
}

function settingList(key) {
  return S.options[key];
}

function optCard(key, admin) {
  const meta = OPT_META[key];
  const list = settingList(key) || [];
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-h"><span>${meta.title}</span><span class="muted tiny" style="font-weight:400">${list.length} 项</span></div>
    <div class="card-b">
      <div class="muted tiny" style="margin-bottom:10px">${meta.desc}</div>
      <div class="chips">
        ${list.length ? list.map((v, i) => `
    <span class="chip">${esc(v)}${admin ? `<button class="chip-x" title="删除" onclick="delOption('${key}',${i})">×</button>` : ''}</span>`).join('') : `<span class="muted tiny">暂无选项</span>`}
      </div>
      ${admin ? `<div class="add-row">
        <input id="opt-${key}" placeholder="输入新选项，回车即可添加" onkeydown="if(event.key==='Enter'){event.preventDefault();addOption('${key}')}"/>
        <button class="btn primary" onclick="addOption('${key}')">添加</button>
      </div>` : ''}
    </div>
  </div>`;
}

function addOption(key) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const inp = $('#opt-' + key);
  const v = inp.value.trim();
  if (!v) { toast('请输入选项内容'); return; }
  const list = settingList(key);
  if (list.includes(v)) { toast('该选项已存在'); return; }
  list.push(v);
  persist();
  renderSettings();
  const next = $('#opt-' + key);
  if (next) next.focus();
  toast('已添加：' + v);
}

function delOption(key, idx) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); return; }
  const list = settingList(key);
  const v = list[idx];
  if (v === undefined) return;
  const n = optionUsage(key, v);
  if (n > 0) {
    openModal('删除选项', `<p>「<b>${esc(v)}</b>」当前被 <b>${n}</b> 条事项使用。删除后不影响这些事项已填的值，但新建事项时不再出现在下拉框中。</p>`, `
      <button class="btn" onclick="closeModal()">取消</button>
      <button class="btn danger" onclick="doDelOption('${key}',${idx})">确认删除</button>`);
    return;
  }
  doDelOption(key, idx);
}

function doDelOption(key, idx) {
  if (typeof isAdmin === 'function' && !isAdmin()) { toast('仅超级用户可修改参数设置'); closeModal(); return; }
  settingList(key).splice(idx, 1);
  persist(); closeModal();
  route();
  toast('已删除');
}

/* ============ 侧栏工具 ============ */
function resetSeed() {
  openModal('恢复示例数据', `<p>将用示例数据<b>覆盖当前所有数据</b>（事项、通知、需求点、FAQ、参数设置），确定继续吗？</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="doResetSeed()">确认恢复</button>`);
}
function doResetSeed() {
  S = seedData(); persist(); closeModal();
  toast('已恢复示例数据');
  route();
}
function clearAll() {
  openModal('清空全部数据', `<p>确定<b style="color:var(--red)">清空所有数据</b>吗？此操作不可恢复（建议先用「导出 CSV」备份）。</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doClearAll()">确认清空</button>`);
}
function doClearAll() {
  S = defaultData(); persist(); closeModal();
  toast('数据已清空');
  route();
}

/* ============ 启动 ============ */
let _appStarted = false;

function startApp() {
  hideLogin();
  reloadUiState(); // 登录/切换账号后，加载该用户自己的筛选状态
  // 今日/本周一览日期在每次登录时重置为当天/本周（仅本次会话内可切换）
  delete _ui.ovDay; delete _ui.ovWeek; saveUi();
  _appStarted = true;
  buildSideUser();
  updateNotifyBadge();
  scheduleNotifyCleanup(); // 启动时清理一个月前的过期通知
  setInterval(scheduleNotifyCleanup, 3600e3); // 运行期间每小时定时清理
  checkDueSoon();
  checkTrackStale();
  route();
  // 优先探测服务器同步（Linux + nginx 部署模式）；未启用时回退本地数据文件模式
  if (typeof probeServerSync === 'function') {
    probeServerSync().then(on => { if (!on && typeof restoreDataFileOnBoot === 'function') restoreDataFileOnBoot(); });
  } else if (typeof restoreDataFileOnBoot === 'function') {
    restoreDataFileOnBoot();
  }
}

/* 数据被外部替换（读取 JSON 文件 / 导入）后刷新界面 */
function refreshApp() {
  if (!_appStarted) return;
  buildSideUser();
  updateNotifyBadge();
  route();
}

function buildSideUser() {
  const u = currentUser();
  const el = document.getElementById('side-user');
  if (el) {
    el.innerHTML = u
      ? `<div class="side-user-line"><span class="avatar sm">${esc(u.username.slice(0, 1).toUpperCase())}</span>
           <span>${esc(u.username)}</span>
           <button class="btn link sm" style="margin-left:auto" onclick="logout()">退出</button></div>`
      : '';
  }
  const navUsers = document.getElementById('nav-users');
  if (navUsers) navUsers.style.display = u && u.role === 'admin' ? '' : 'none';
  // 侧栏底部三按钮为原始由上往下布局：数据文件关联所有人可见；
  // 恢复示例数据、清空全部数据仅超级用户可见（HTML 默认内联隐藏，防止时序闪现）
  const admin = u && u.role === 'admin';
  ['btn-seed', 'btn-clear'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = admin ? '' : 'none';
  });
}

window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btn-seed').onclick = resetSeed;
  document.getElementById('btn-clear').onclick = clearAll;
  const btnData = document.getElementById('btn-data');
  if (btnData) btnData.onclick = openDataFileModal;
  document.getElementById('modal-mask').addEventListener('click', e => {
    // 点击弹窗外部不关闭，需通过「保存/取消/关闭」按钮操作
  });

  // 登录框交互
  const lu = document.getElementById('login-user');
  const lp = document.getElementById('login-pwd');
  if (lu) lu.addEventListener('keydown', e => { if (e.key === 'Enter') lp.focus(); });
  if (lp) lp.addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  const lb = document.getElementById('login-btn');
  if (lb) lb.onclick = doLogin;

  window.addEventListener('hashchange', route);

  // 自动刷新保存：所有变更操作即时 persist；关闭页面前兜底保存（避免覆盖其他标签页更新的数据）；
  // 其他标签页保存数据后，本页通过 storage 事件自动加载并刷新当前页面
  window.addEventListener('beforeunload', () => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const saved = raw ? (JSON.parse(raw).savedAt || 0) : 0;
      if ((S.savedAt || 0) >= saved) persist();
    } catch (e) { /* 忽略 */ }
  });
  window.addEventListener('storage', e => {
    if (e.key !== STORE_KEY || !_appStarted) return;
    S = loadData();
    refreshApp();
  });

  if (currentUser()) startApp(); else showLogin();
});
