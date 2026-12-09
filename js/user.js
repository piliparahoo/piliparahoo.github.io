/* ============ 用户与登录 ============ */

const SESSION_KEY = 'tm.session';

/* 简易加盐哈希（本地校验用，非强加密；密码不以明文落盘） */
function makeSalt() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
function hashPwd(pwd, salt) {
  let h1 = 0x811c9dc5, h2 = 0x1000193;
  const s = String(salt) + '::' + String(pwd);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = ((h1 ^ c) * 16777619) >>> 0;
    h2 = (((h2 << 5) + h2 + c) >>> 0);
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/* 初始账号种子 */
function seedUsers() {
  const salt = makeSalt();
  return [{
    id: 'u_admin',
    username: 'admin',
    salt,
    passwordHash: hashPwd('password', salt),
    role: 'admin',
    createdAt: Date.now()
  }];
}

function currentUser() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    const u = (S.users || []).find(x => x.id === s.id);
    return u ? { id: u.id, username: u.username, role: u.role } : null;
  } catch (e) { return null; }
}
function isAdmin() {
  const u = currentUser();
  return !!u && u.role === 'admin';
}

/* ---------- 登录 ---------- */
function setLoginErr(msg) {
  const el = $('#login-err');
  if (el) { el.textContent = msg || ''; el.style.visibility = msg ? 'visible' : 'hidden'; }
}

function doLogin() {
  const u = $('#login-user').value.trim();
  const p = $('#login-pwd').value;
  if (!u || !p) { setLoginErr('请输入用户名和密码'); return; }
  const user = (S.users || []).find(x => x.username.toLowerCase() === u.toLowerCase());
  if (!user || user.passwordHash !== hashPwd(p, user.salt)) {
    setLoginErr('用户名或密码错误');
    $('#login-pwd').select();
    return;
  }
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: user.id, username: user.username, role: user.role, at: Date.now() }));
  $('#login-pwd').value = '';
  setLoginErr('');
  startApp();
}

function showLogin() {
  const mask = $('#login-mask');
  if (!mask) return;
  mask.hidden = false;
  const app = document.querySelector('.app');
  if (app) app.style.display = 'none';
  // 登录提示：不显示默认账号信息
  const hint = $('#login-hint');
  if (hint) hint.innerHTML = '';
  setTimeout(() => { const i = $('#login-user'); if (i) i.focus(); }, 50);
}

function hideLogin() {
  const mask = $('#login-mask');
  if (mask) mask.hidden = true;
  const app = document.querySelector('.app');
  if (app) app.style.display = '';
}

function logout() {
  sessionStorage.removeItem(SESSION_KEY);
  location.reload();
}

/* ---------- 页面：用户管理 ---------- */
function renderUsers() {
  const me = currentUser();
  if (!isAdmin()) {
    $('#topbar-actions').innerHTML = '';
    $('#view').innerHTML = `<div class="card"><div class="empty"><div class="big">🔒</div>仅超级用户可访问用户管理</div></div>`;
    return;
  }
  $('#topbar-actions').innerHTML = `
    <button class="btn primary" onclick="userForm()">＋ 新增用户</button>
    <button class="btn" onclick="changePwdForm()">修改我的密码</button>`;

  const users = [...S.users].sort((a, b) => (a.role === b.role ? a.username.localeCompare(b.username) : a.role === 'admin' ? -1 : 1));
  $('#view').innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div class="card-b" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div class="avatar">${esc(me.username.slice(0, 1).toUpperCase())}</div>
        <div>
          <div style="font-weight:600">${esc(me.username)} <span class="tag s-doing">超级用户</span></div>
          <div class="muted tiny">当前登录账号 · 可管理用户与全部数据</div>
        </div>
        <button class="btn sm" style="margin-left:auto" onclick="logout()">退出登录</button>
      </div>
    </div>
    <div class="card">
      <div class="card-h"><span>用户列表</span><span class="muted tiny" style="font-weight:400">共 ${users.length} 个账号</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>用户名</th><th style="width:90px">角色</th><th>说明</th><th style="width:150px">创建时间</th><th style="width:230px">操作</th></tr></thead>
          <tbody>
            ${users.map(u => `<tr>
              <td><div style="font-weight:600">${esc(u.username)}${u.id === me.id ? ' <span class="muted tiny">（我）</span>' : ''}</div></td>
              <td>${u.role === 'admin' ? '<span class="tag s-doing">超级用户</span>' : '<span class="tag s-todo">普通用户</span>'}</td>
              <td class="muted tiny">${esc(u.desc || '—')}</td>
              <td class="muted">${fmtDate(u.createdAt || Date.now())}</td>
              <td>
                <button class="btn sm" onclick="userEditForm('${u.id}')">编辑</button>
                <button class="btn sm" onclick="resetPwdForm('${u.id}')">重置密码</button>
                ${u.id === me.id || (u.role === 'admin' && users.filter(x => x.role === 'admin').length <= 1)
      ? '' : `<button class="btn sm danger" onclick="delUser('${u.id}')">删除</button>`}
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="card-b muted tiny" style="border-top:1px solid var(--line)">
        提示：登录用户即「事项编辑 / 需求编辑」中处理人下拉的选项来源。密码以本地哈希方式保存，仅用于本机登录校验。
      </div>
    </div>`;
}

function userForm() {
  openModal('新增用户', `
    <div class="field"><label>用户名 *</label><input id="uf-name" placeholder="例如：zhangsan" autocomplete="off"/></div>
    <div class="row2">
      <div class="field"><label>密码 *</label><input id="uf-pwd" type="password" placeholder="至少 4 位" autocomplete="new-password"/></div>
      <div class="field"><label>确认密码 *</label><input id="uf-pwd2" type="password" autocomplete="new-password"/></div>
    </div>
    <div class="field"><label>角色</label><select id="uf-role">
      <option value="user">普通用户</option>
      <option value="admin">超级用户</option>
    </select></div>
    <div class="field"><label>说明</label><textarea id="uf-desc" placeholder="该用户的用途、所属团队等备注信息（可选）"></textarea></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveUser()">创建</button>
  `);
}

function saveUser() {
  const name = $('#uf-name').value.trim();
  const p1 = $('#uf-pwd').value, p2 = $('#uf-pwd2').value;
  const role = $('#uf-role').value;
  const desc = $('#uf-desc') ? $('#uf-desc').value.trim() : '';
  if (!name) { toast('请输入用户名'); return; }
  if (p1.length < 4) { toast('密码至少 4 位'); return; }
  if (p1 !== p2) { toast('两次输入的密码不一致'); return; }
  if ((S.users || []).some(u => u.username.toLowerCase() === name.toLowerCase())) { toast('用户名已存在'); return; }
  const salt = makeSalt();
  S.users.push({ id: uid('u'), username: name, salt, passwordHash: hashPwd(p1, salt), role, desc, createdAt: Date.now() });
  persist(); closeModal(); toast('用户已创建'); renderUsers();
}

/* ---------- 编辑用户（说明 / 角色） ---------- */
function userEditForm(id) {
  const u = S.users.find(x => x.id === id);
  if (!u) return;
  openModal('编辑用户 · ' + u.username, `
    <div class="field"><label>用户名</label><input value="${esc(u.username)}" disabled/></div>
    <div class="field"><label>角色</label><select id="ue-role">
      <option value="user" ${u.role === 'user' ? 'selected' : ''}>普通用户</option>
      <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>超级用户</option>
    </select></div>
    <div class="field"><label>说明</label><textarea id="ue-desc" placeholder="该用户的用途、所属团队等备注信息（可选）">${esc(u.desc || '')}</textarea></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveUserEdit('${id}')">保存</button>
  `);
  $('#ue-desc').focus();
}

function saveUserEdit(id) {
  const u = S.users.find(x => x.id === id);
  if (!u) return;
  const role = $('#ue-role').value;
  // 至少保留一个超级用户
  if (u.role === 'admin' && role !== 'admin' && S.users.filter(x => x.role === 'admin').length <= 1) {
    toast('至少需要保留一个超级用户'); return;
  }
  u.role = role;
  u.desc = $('#ue-desc').value.trim();
  persist(); closeModal(); toast('用户已更新'); renderUsers();
}

function resetPwdForm(id) {
  const u = S.users.find(x => x.id === id);
  if (!u) return;
  openModal('重置密码 · ' + u.username, `
    <div class="field"><label>新密码 *</label><input id="rp-pwd" type="password" placeholder="至少 4 位" autocomplete="new-password"/></div>
    <div class="field"><label>确认新密码 *</label><input id="rp-pwd2" type="password" autocomplete="new-password"/></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveResetPwd('${id}')">保存</button>
  `);
  $('#rp-pwd').focus();
}

function saveResetPwd(id) {
  const u = S.users.find(x => x.id === id);
  if (!u) return;
  const p1 = $('#rp-pwd').value, p2 = $('#rp-pwd2').value;
  if (p1.length < 4) { toast('密码至少 4 位'); return; }
  if (p1 !== p2) { toast('两次输入的密码不一致'); return; }
  u.salt = makeSalt();
  u.passwordHash = hashPwd(p1, u.salt);
  persist(); closeModal(); toast('密码已重置'); renderUsers();
}

function changePwdForm() {
  const me = currentUser();
  if (!me) return;
  openModal('修改我的密码', `
    <div class="muted tiny">账号：<b>${esc(me.username)}</b></div>
    <div class="field"><label>当前密码 *</label><input id="cp-old" type="password" autocomplete="current-password"/></div>
    <div class="field"><label>新密码 *</label><input id="cp-new" type="password" placeholder="至少 4 位" autocomplete="new-password"/></div>
    <div class="field"><label>确认新密码 *</label><input id="cp-new2" type="password" autocomplete="new-password"/></div>
  `, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn primary" onclick="saveChangePwd()">保存</button>
  `);
  $('#cp-old').focus();
}

function saveChangePwd() {
  const me = currentUser();
  const u = S.users.find(x => x.id === me.id);
  if (!u) return;
  const oldP = $('#cp-old').value, p1 = $('#cp-new').value, p2 = $('#cp-new2').value;
  if (hashPwd(oldP, u.salt) !== u.passwordHash) { toast('当前密码不正确'); return; }
  if (p1.length < 4) { toast('新密码至少 4 位'); return; }
  if (p1 !== p2) { toast('两次输入的新密码不一致'); return; }
  u.salt = makeSalt();
  u.passwordHash = hashPwd(p1, u.salt);
  persist(); closeModal(); toast('密码已修改'); renderUsers();
}

function delUser(id) {
  const u = S.users.find(x => x.id === id);
  if (!u) return;
  if (u.role === 'admin' && S.users.filter(x => x.role === 'admin').length <= 1) {
    toast('至少需要保留一个超级用户');
    return;
  }
  openModal('删除用户', `<p>确定删除用户「<b>${esc(u.username)}</b>」吗？该账号将无法再登录，但历史事项数据不受影响。</p>`, `
    <button class="btn" onclick="closeModal()">取消</button>
    <button class="btn danger" onclick="doDelUser('${id}')">确认删除</button>`);
}
function doDelUser(id) {
  S.users = S.users.filter(x => x.id !== id);
  persist(); closeModal(); toast('用户已删除'); renderUsers();
}
