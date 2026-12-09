/* ============ 数据层：localStorage ============ */
const STORE_KEY = 'taskmanager.data.v1';

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/* 参数设置里的默认下拉选项（仅首次创建数据时写入，之后完全由用户维护） */
function defaultOptions() {
  return {
    modules: ['用户中心', '订单系统', '支付模块', '数据报表', '基础架构'],
    categories: ['功能缺陷', '性能问题', '需求变更', '兼容性问题', '咨询答疑'],
    contacts: [],
    projects: [],
    projectModules: {},
    archiveChecks: ['已完成业务验证', '查无问题，无需修复'],
    archiveChecksMin: 1,
    trackPresets: ['进度正常推进中', '问题已定位，正在修复', '等待客户反馈']
  };
}

function seedData() {
  const now = Date.now();
  const day = 86400000;
  return {
    savedAt: now,
    users: seedUsers(),
    options: defaultOptions(),
    tasks: [
      { id: uid('t'), title: '搭建项目基础框架', desc: '初始化代码仓库，确定技术选型与目录结构', assignee: '张伟', module: '基础架构', category: '需求变更', contact: '张伟', workload: 3, priority: 'high', launchDate: fmtDate(now + 10 * day), due: fmtDate(now + 3 * day), status: 'done', createdAt: now - 6 * day, doneAt: now - 2 * day, remarks: [{ id: uid('rk'), text: '框架已通过评审，可以开始业务开发。', author: 'admin', time: now - 2 * day }] },
      { id: uid('t'), title: '完成登录注册模块', desc: '支持账号密码登录，预留手机号验证码入口', assignee: '李娜', module: '用户中心', category: '功能缺陷', contact: '王强', workload: 5, priority: 'high', launchDate: fmtDate(now + 12 * day), due: fmtDate(now + 5 * day), status: 'doing', createdAt: now - 4 * day, doneAt: null, remarks: [] },
      { id: uid('t'), title: '设计数据库表结构', desc: '用户表、事项表、通知表等核心表的字段设计', assignee: '王强', module: '基础架构', category: '需求变更', contact: '张伟', workload: 2, priority: 'mid', launchDate: fmtDate(now + 15 * day), due: fmtDate(now + 2 * day), status: 'doing', createdAt: now - 3 * day, doneAt: null, remarks: [] },
      { id: uid('t'), title: '编写接口文档', desc: '整理 RESTful 接口规范，输出到共享文档', assignee: '赵敏', module: '数据报表', category: '咨询答疑', contact: '李娜', workload: 1.5, priority: 'mid', launchDate: fmtDate(now + 20 * day), due: fmtDate(now + 7 * day), status: 'todo', createdAt: now - 2 * day, doneAt: null, remarks: [] },
      { id: uid('t'), title: '首屏性能优化', desc: '图片懒加载、资源压缩、CDN 配置', assignee: '张伟', module: '基础架构', category: '性能问题', contact: '赵敏', workload: 2, priority: 'low', launchDate: fmtDate(now + 25 * day), due: fmtDate(now + 14 * day), status: 'todo', createdAt: now - 1 * day, doneAt: null, remarks: [] },
      { id: uid('t'), title: '修复移动端白屏问题', desc: '部分安卓机型首屏渲染异常，需排查', assignee: '李娜', module: '用户中心', category: '兼容性问题', contact: '王强', workload: 1, priority: 'high', launchDate: fmtDate(now + 8 * day), due: fmtDate(now + 1 * day), status: 'todo', createdAt: now - 5 * day, doneAt: null, remarks: [] }
    ],
    notifications: [
      { id: uid('n'), type: 'assign', text: '「完成登录注册模块」已指派给 李娜', time: now - 4 * day, readBy: ['u_admin'], hiddenBy: [] },
      { id: uid('n'), type: 'status', text: '「搭建项目基础框架」状态变更为：已完成', time: now - 2 * day, readBy: [], hiddenBy: [] },
      { id: uid('n'), type: 'due', text: '提醒：「修复移动端白屏问题」将于明天截止，当前状态待办', time: now - 3600e3, readBy: [], hiddenBy: [] },
      { id: uid('n'), type: 'assign', text: '「修复移动端白屏问题」已指派给 李娜', time: now - 5 * day, readBy: [], hiddenBy: [] }
    ],
    requirements: [
      { id: uid('r'), code: 'REQ-001', name: '用户登录注册', desc: '支持账号密码、手机验证码两种登录方式', priority: 'high', workload: 5, progress: 100, status: 'done' },
      { id: uid('r'), code: 'REQ-002', name: '事项创建与指派', desc: '创建事项时可指定责任人、优先级与截止日期', priority: 'high', workload: 3, progress: 100, status: 'done' },
      { id: uid('r'), code: 'REQ-003', name: '站内消息通知', desc: '事项指派、状态变更、截止提醒自动推送通知', priority: 'mid', workload: 3, progress: 60, status: 'dev' },
      { id: uid('r'), code: 'REQ-004', name: '工作统计报表', desc: '按人员、状态、时间维度统计事项完成情况', priority: 'mid', workload: 2, progress: 30, status: 'dev' },
      { id: uid('r'), code: 'REQ-005', name: '需求点进度跟踪', desc: '功能需求点清单化管理，标记开发进度', priority: 'low', workload: 1, progress: 0, status: 'todo' },
      { id: uid('r'), code: 'REQ-006', name: '常见问题知识库', desc: '沉淀团队 FAQ，支持检索', priority: 'low', workload: 1, progress: 0, status: 'todo' }
    ],
    docs: [
      { id: uid('d'), name: '项目需求说明书', type: 'web', url: 'https://example.com/docs/requirements.pdf', createdAt: now - 10 * day },
      { id: uid('d'), name: 'UI 设计规范', type: 'web', url: 'https://example.com/docs/ui-guide.html', createdAt: now - 8 * day }
    ],
    forms: [
      (() => {
        const fld = [uid('fl'), uid('fl'), uid('fl')];
        return {
          id: uid('fm'), title: '生产发布申请', desc: '示例模板：版本上线前填写发布信息，由超级用户维护模板',
          status: 'open', createdBy: 'admin', createdAt: now - 3 * day,
          fields: [
            { id: fld[0], type: 'text', label: '发布说明', options: [] },
            { id: fld[1], type: 'select', label: '发布环境', options: ['测试环境', '预发布环境', '生产环境'] },
            { id: fld[2], type: 'checkbox', label: '影响范围', options: ['用户中心', '订单系统', '数据报表'] }
          ],
          records: [
            { id: uid('fr'), createdBy: 'admin', createdAt: now - 2 * day, updatedAt: now - 2 * day, values: { [fld[0]]: '示例：V2.3.0 版本上线', [fld[1]]: '生产环境', [fld[2]]: ['用户中心'] } }
          ]
        };
      })()
    ],
    faqs: [
      { id: uid('f'), q: '欢迎使用事项管理系统', a: '本系统包含事项清单、已归档、通知、需求点清单、公告、灵活表单等模块。日常事项在「事项清单」中跟踪，需求沉淀在「需求点清单」，团队公告请关注本页面。', updatedAt: now - 6 * day },
      { id: uid('f'), q: '数据备份提醒', a: '所有数据保存在当前浏览器或服务器 data.json 中，请定期使用各页面右上角的「导出 CSV」进行备份，重要变更建议导出留档。', updatedAt: now - 5 * day },
      { id: uid('f'), q: '批量导入权限说明', a: '事项、需求点、公告、灵活表单记录的 CSV 批量导入仅限超级用户操作；普通用户可使用导出功能备份数据。', updatedAt: now - 4 * day },
      { id: uid('f'), q: '事项归档规则', a: '事项状态改为「已完成」或「已终止」后自动移入「已归档」菜单，归档前需补全必填信息，归档后仅可查看，超级用户可删除。', updatedAt: now - 3 * day }
    ]
  };
}

function fmtDate(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function defaultData() {
  return { savedAt: 0, users: [], options: { modules: [], categories: [], contacts: [] }, tasks: [], notifications: [], requirements: [], docs: [], faqs: [] };
}

/* 数据结构归一化：补齐缺失字段（用于文件导入/迁移） */
function normalizeData(d) {
  const base = defaultData();
  const out = Object.assign(base, d || {});
  // 旧版本筛选条件曾存于共享数据，现改为各用户本地独立保存，这里清理掉
  ['_taskFilter', '_archiveFilter', '_reqFilter', '_faqKw'].forEach(k => { delete out[k]; });
  if (!Array.isArray(out.users) || !out.users.length) out.users = seedUsers();
  if (!out.options) out.options = defaultOptions();
  if (!Array.isArray(out.options.modules)) out.options.modules = defaultOptions().modules;
  if (!Array.isArray(out.options.categories)) out.options.categories = defaultOptions().categories;
  if (!Array.isArray(out.options.contacts)) out.options.contacts = [];
  if (!Array.isArray(out.options.projects)) out.options.projects = [];
  if (!out.options.projectModules || Array.isArray(out.options.projectModules) || typeof out.options.projectModules !== 'object') out.options.projectModules = {};
  if (!Array.isArray(out.options.archiveChecks)) out.options.archiveChecks = defaultOptions().archiveChecks;
  if (!(Number(out.options.archiveChecksMin) >= 1)) out.options.archiveChecksMin = 1;
  if (!Array.isArray(out.options.trackPresets)) out.options.trackPresets = defaultOptions().trackPresets;
  delete out.members; // 旧版「处理人名单」已废弃：处理人下拉改用用户管理账号
  ['tasks', 'notifications', 'requirements', 'docs', 'faqs', 'forms'].forEach(k => { if (!Array.isArray(out[k])) out[k] = []; });
  // 通知已读状态迁移为按用户独立（readBy）
  const allIds = out.users.map(u => u.id);
  out.notifications.forEach(n => {
    const wasRead = n.read === true;
    if (!Array.isArray(n.readBy)) n.readBy = wasRead ? [...allIds] : [];
    if (!Array.isArray(n.hiddenBy)) n.hiddenBy = wasRead ? [...allIds] : [];
    delete n.read;
  });
  // 事项备注数组补齐；处理人回归单字符串（老数据的 assignees 数组取第一位）
  out.tasks.forEach((t, i) => {
    if (!Array.isArray(t.remarks)) t.remarks = [];
    if (!Array.isArray(t.tracks)) t.tracks = [];
    if (!Array.isArray(t.todos)) t.todos = [];
    if (!t.code) t.code = 'TASK-' + String(i + 1).padStart(4, '0');
    if (t.planStart === undefined || t.planStart === null) t.planStart = '';
    if (Array.isArray(t.assignees)) {
      if (!t.assignee && t.assignees.length) t.assignee = t.assignees[0];
      delete t.assignees;
    }
    if (t.assignee === undefined || t.assignee === null) t.assignee = '';
    // 已归档事项缺归档时间（旧数据/导入）：从「已完成。」「已终止。」跟踪记录时间或更新时间补齐
    if ((t.status === 'done' || t.status === 'terminated') && !t.doneAt) {
      const arc = t.tracks.filter(x => /^(已完成|已终止)[。.]/.test(String(x.text || ''))).map(x => x.time || 0);
      t.doneAt = arc.length ? Math.max(...arc) : (t.updatedAt || Date.now());
    }
  });
  // 灵活表单结构补齐
  out.forms.forEach(f => {
    if (!Array.isArray(f.fields)) f.fields = [];
    if (!Array.isArray(f.records)) f.records = [];
    if (!Array.isArray(f.editors)) f.editors = [];
    if (!f.status) f.status = 'open';
    f.fields.forEach(fd => {
      if (!fd.id) fd.id = uid('fl');
      if (!Array.isArray(fd.options)) fd.options = [];
    });
    f.records.forEach(r => { if (!r.values || typeof r.values !== 'object') r.values = {}; });
  });
  // 需求点功能模块补齐；备注补 id（供单独删除）
  out.requirements.forEach(r => {
    if (r.module === undefined) r.module = '';
    if (r.progress === undefined || isNaN(parseFloat(r.progress))) r.progress = r.status === 'done' ? 100 : 0;
    if (!Array.isArray(r.remarks)) r.remarks = [];
    r.remarks.forEach(m => { if (!m.id) m.id = uid('rk'); if (m.by === undefined) m.by = ''; if (!m.at) m.at = Date.now(); });
  });
  // 资料文件类型补齐：按 URL 推断 网页/文件
  out.docs.forEach(d => { if (!d.type) d.type = /^https?:/i.test(d.url || '') ? 'web' : 'file'; });
  return out;
}

function loadData() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      // 老版本数据迁移：补齐 options / users / savedAt
      if (!d.options) d.options = defaultOptions();
      if (!Array.isArray(d.options.modules)) d.options.modules = defaultOptions().modules;
      if (!Array.isArray(d.options.categories)) d.options.categories = defaultOptions().categories;
      if (!Array.isArray(d.users) || !d.users.length) d.users = seedUsers();
      if (!d.savedAt) d.savedAt = Date.now();
      return normalizeData(d);
    }
  } catch (e) { /* 数据损坏则重建 */ }
  const seed = seedData();
  saveData(seed);
  return seed;
}

function saveData(state) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    console.error('保存失败', e);
  }
}
