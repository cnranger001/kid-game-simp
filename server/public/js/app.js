/* 企业数据中台 - 前端 */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

/* ============ 基础工具 ============ */
function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtSize(b) {
  if (b > 1024 * 1024) return (b / 1024 / 1024).toFixed(2) + ' MB';
  if (b > 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}
function fmtNum(n) { return String(n === null || n === undefined ? '' : n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function cellVal(v) { return v === null || v === undefined ? '' : v; }
function ts(s) { return s ? String(s).slice(5, 16) : ''; }

const API = {
  async req(url, opt) {
    const r = await fetch(url, opt);
    let j;
    try { j = await r.json(); } catch (e) { throw new Error('服务器返回异常 ' + r.status); }
    if (!j.ok) throw new Error(j.error || '请求失败');
    return j.data;
  },
  get: u => API.req(u),
  post: (u, b) => API.req(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }),
  put: (u, b) => API.req(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }),
  del: u => API.req(u, { method: 'DELETE' })
};

const UI = {
  toast(msg, type) {
    const d = document.createElement('div');
    d.className = 'toast ' + (type || '');
    d.textContent = msg;
    $('#toasts').appendChild(d);
    setTimeout(() => { d.style.opacity = '0'; d.style.transform = 'translateX(20px)'; }, 2400);
    setTimeout(() => d.remove(), 2700);
  },
  modal(title, body, foot, wide) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = body;
    $('#modal-foot').innerHTML = foot || '';
    $('#modal').className = 'modal' + (wide ? ' wide' : '');
    $('#mask').classList.add('on');
  },
  closeModal() { $('#mask').classList.remove('on'); },
  confirm(msg, onYes, yesText, danger) {
    UI.modal('请确认', '<div style="font-size:14px;line-height:1.8">' + msg + '</div>',
      '<button class="btn" onclick="UI.closeModal()">取消</button>' +
      '<button class="btn ' + (danger ? 'danger' : 'primary') + '" id="cfy">' + (yesText || '确定') + '</button>');
    $('#cfy').onclick = () => { UI.closeModal(); onYes(); };
  },
  loading(msg) { UI.modal('处理中', '<div style="text-align:center;padding:24px;color:var(--sub)">' + (msg || '请稍候') + '…</div>', ''); }
};
window.UI = UI;

/* ============ 应用主体 ============ */
const App = {
  tables: [], cur: null, route: 'dashboard',
  grid: null, q: '', filters: {}, sort: 'id', dir: 'desc', page: 1, size: 20, sel: new Set(),
  settings: {},

  async init() {
    $$('#nav .nav-item').forEach(a => a.onclick = () => App.go(a.dataset.route));
    $('#mask').onclick = e => { if (e.target.id === 'mask') UI.closeModal(); };
    document.addEventListener('keydown', e => { if (e.key === 'Escape') UI.closeModal(); });
    await App.boot();
    App.go(location.hash.slice(1) || 'dashboard');
  },
  async boot() {
    try {
      App.tables = await API.get('/api/tables');
      App.settings = await API.get('/api/settings');
    } catch (e) { UI.toast('读取失败：' + e.message, 'err'); }
    document.title = (App.settings.company || '企业') + ' · 数据中台';
  },
  reload() { App.boot().then(() => App.go(App.route, true)); UI.toast('已刷新'); },

  go(route, keep) {
    App.route = route || 'dashboard';
    location.hash = App.route;
    $$('#nav .nav-item').forEach(a => a.classList.toggle('on', a.dataset.route === App.route));
    const names = { dashboard: '数据概览', tables: '数据表', download: '数据下载', console: 'SQL 控制台', logs: '操作日志', settings: '系统设置' };
    $('#crumb-main').textContent = names[App.route] || '';
    $('#crumb-sub').textContent = App.route === 'tables' && App.cur
      ? (App.tables.find(t => t.name === App.cur) || {}).label || '' : '';
    const v = $('#view');
    v.innerHTML = '<div class="empty"><div class="ic">⏳</div>加载中…</div>';
    ({ dashboard: R.dashboard, tables: R.tables, download: R.download, console: R.console, logs: R.logs, settings: R.settings }[App.route]
      || R.dashboard)();
  },
  async needTables() { if (!App.tables.length) App.tables = await API.get('/api/tables'); }
};
window.App = App;

/* ============ 1. 数据概览 ============ */
const R = {};
R.dashboard = async () => {
  let ov;
  try { ov = await API.get('/api/overview'); } catch (e) { $('#view').innerHTML = '<div class="empty">读取失败：' + esc(e.message) + '</div>'; return; }
  App.tables = ov.list;
  const max = Math.max(1, ...ov.list.map(t => t.rows));
  const bars = ov.list.length ? ov.list.slice().sort((a, b) => b.rows - a.rows).slice(0, 8).map(t =>
    `<div class="bar-row"><div class="bt"><span>${esc(t.label)}</span><span class="muted">${fmtNum(t.rows)} 条</span></div>
     <div class="bar"><i style="width:${(t.rows / max * 100).toFixed(1)}%"></i></div></div>`).join('')
    : '<div class="empty" style="padding:24px">还没有数据表，先「建表」或「导入数据」</div>';

  $('#view').innerHTML = `
  <div class="kpis">
    <div class="kpi"><div class="ic">🗂️</div><div><div class="v">${ov.tables}</div><div class="k">数据表</div></div></div>
    <div class="kpi g"><div class="ic">📄</div><div><div class="v">${fmtNum(ov.records)}</div><div class="k">数据记录总数</div></div></div>
    <div class="kpi y"><div class="ic">🆕</div><div><div class="v">${fmtNum(ov.today)}</div><div class="k">今日新增</div></div></div>
    <div class="kpi p"><div class="ic">💾</div><div><div class="v">${fmtSize(ov.size)}</div><div class="k">数据库体积（SQLite）</div></div></div>
  </div>
  <div class="card" style="margin-bottom:16px">
    <div class="card-h"><b>⚡ 快捷操作</b><span class="sub">常用入口</span></div>
    <div class="card-b row">
      <button class="btn primary" onclick="R.newTable()">＋ 新建数据表</button>
      <button class="btn" onclick="R.importData()">📥 导入 CSV / Excel</button>
      <button class="btn ok" onclick="location='/api/export/all.zip'">📦 下载全部数据（ZIP）</button>
      <button class="btn" onclick="App.go('tables')">🗂️ 浏览数据表</button>
    </div>
  </div>
  <div class="row" style="align-items:flex-start">
    <div class="card" style="flex:1.2;min-width:300px">
      <div class="card-h"><b>📊 各表记录分布</b><span class="sub">Top ${Math.min(8, ov.list.length)}</span></div>
      <div class="card-b"><div class="bars">${bars}</div></div>
    </div>
    <div class="card" style="flex:1;min-width:300px">
      <div class="card-h"><b>📜 最近操作</b><span class="sub">审计日志</span>
        <span class="spacer"></span><button class="btn sm ghost" onclick="App.go('logs')">全部</button></div>
      <div class="card-b nopad" style="padding:8px 16px"><div class="tl">${(ov.recent || []).map(l =>
        `<div class="tl-item"><span class="t">${esc(ts(l.ts))}</span><span class="d"><b>${esc(l.action)}</b>
         ${esc(l.target || '')} <span>${esc((l.detail || '').slice(0, 40))}</span></span></div>`).join('') || '<div class="empty" style="padding:20px">暂无记录</div>'}</div></div>
    </div>
  </div>`;
  $('#db-meta').textContent = `${ov.tables} 张表 · ${fmtNum(ov.records)} 条 · ${fmtSize(ov.size)}`;
};

/* ============ 2. 数据表 ============ */
R.tables = async () => {
  await App.needTables();
  const v = $('#view');
  if (!App.tables.length) {
    v.innerHTML = `<div class="empty"><div class="ic">🗂️</div><div>还没有任何数据表</div>
      <div style="margin-top:14px;display:flex;gap:10px;justify-content:center">
        <button class="btn primary" onclick="R.newTable()">＋ 新建数据表</button>
        <button class="btn" onclick="R.importData()">📥 导入 CSV / Excel</button></div></div>`;
    return;
  }
  v.innerHTML = `<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:nowrap">
    <div class="card" style="flex:0 0 250px;min-width:210px">
      <div class="card-h"><b>数据表</b><span class="spacer"></span>
        <button class="btn sm" onclick="R.newTable()" title="新建">＋</button></div>
      <div class="card-b nopad" style="padding:6px 8px">
        <input id="tbl-search" placeholder="🔍 搜索表名" style="margin-bottom:6px" oninput="R.filterTableList(this.value)">
        <table class="tlist"><tbody id="tbl-list"></tbody></table>
      </div>
    </div>
    <div class="card" style="flex:1;min-width:0" id="grid-card"></div>
  </div>`;
  R.filterTableList('');
  if (!App.cur || !App.tables.some(t => t.name === App.cur)) App.cur = App.tables[0].name;
  R.openTable(App.cur);
};
R.filterTableList = q => {
  q = (q || '').toLowerCase();
  const list = App.tables.filter(t => !q || t.label.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  $('#tbl-list').innerHTML = list.map(t =>
    `<tr class="${t.name === App.cur ? 'on' : ''}" onclick="R.openTable('${t.name}')">
       <td><div class="n">${esc(t.label)} ${t.seeded ? '<span class="badge">示例</span>' : ''}</div>
           <div class="c mono">${esc(t.name)} · ${fmtNum(t.rows)} 条 · ${t.cols} 字段</div></td></tr>`).join('')
    || '<tr><td class="muted" style="padding:14px">没有匹配的表</td></tr>';
};

R.openTable = async name => {
  App.cur = name; App.page = 1; App.q = ''; App.filters = {}; App.sel = new Set();
  App.sort = 'id'; App.dir = 'desc';
  R.filterTableList(($('#tbl-search') || {}).value || '');
  $('#crumb-sub').textContent = (App.tables.find(t => t.name === App.cur) || {}).label || '';
  await R.loadRows();
};

R.loadRows = async () => {
  const p = new URLSearchParams({
    page: App.page, size: App.size, q: App.q, sort: App.sort, dir: App.dir,
    filters: JSON.stringify(App.filters)
  });
  try {
    App.grid = await API.get(`/api/tables/${App.cur}/rows?${p}`);
  } catch (e) { UI.toast(e.message, 'err'); return; }
  R.renderGrid();
};

R.renderGrid = () => {
  const g = App.grid, t = App.tables.find(x => x.name === App.cur) || {};
  const cols = g.columns;
  const head = cols.map(c => {
    const on = App.sort === c.name;
    return `<th class="sortable ${c.type === 'INTEGER' || c.type === 'REAL' || c.type === 'NUMERIC' ? 'num' : ''}"
      onclick="R.sortBy('${c.name}')">${esc(c.label || c.name)}
      <span class="muted" style="font-size:10px">${on ? (App.dir === 'asc' ? '▲' : '▼') : '⇅'}</span></th>`;
  }).join('');
  const body = g.rows.map(r => `<tr class="${App.sel.has(r.id) ? 'sel' : ''}">
    <td class="idx"><input type="checkbox" ${App.sel.has(r.id) ? 'checked' : ''} onchange="R.selRow(${r.id},this.checked)"></td>
    <td class="idx muted">${r.id}</td>
    ${cols.map(c => `<td class="${c.type === 'INTEGER' || c.type === 'REAL' || c.type === 'NUMERIC' ? 'num' : ''}"
        ondblclick="R.editCell(this,${r.id},'${c.name}','${c.type}')" title="双击编辑">
        <span class="editable">${esc(cellVal(r[c.name]))}</span></td>`).join('')}
    <td class="act"><span class="link" onclick="R.editRow(${r.id})">编辑</span>
      <span class="link" style="color:var(--err);margin-left:8px" onclick="R.delRow(${r.id})">删除</span></td>
  </tr>`).join('');

  const filterRow = cols.map(c =>
    `<div class="fi"><label>${esc(c.label)}</label>
     <input data-f="${c.name}" value="${esc(App.filters[c.name] || '')}" placeholder="包含…" oninput="R.setFilter('${c.name}',this.value)"></div>`).join('');

  const pager = [];
  const add = (p, txt, dis) => pager.push(`<button class="pg ${p === App.page ? 'on' : ''}" ${dis ? 'disabled' : ''} onclick="R.goPage(${p})">${txt}</button>`);
  add(App.page - 1, '‹', App.page <= 1);
  const st = Math.max(1, App.page - 2), en = Math.min(g.pages, st + 4);
  for (let i = st; i <= en; i++) add(i, i);
  add(App.page + 1, '›', App.page >= g.pages);

  $('#grid-card').innerHTML = `
    <div class="card-h">
      <b>${esc(t.label || t.name)}</b><span class="sub mono">${esc(t.name)}</span>
      <span class="badge b">${fmtNum(g.total)} 条</span>
      <span class="spacer"></span>
      <input id="gsearch" style="width:180px;margin-right:6px" placeholder="🔍 全表搜索" value="${esc(App.q)}"
             onkeydown="if(event.key==='Enter')R.doSearch(this.value)">
      <button class="btn sm" onclick="R.doSearch(($('#gsearch')||{}).value||'')">搜索</button>
      <button class="btn sm" onclick="R.toggleFilter()">筛选</button>
      <button class="btn sm primary" onclick="R.newRow()">＋ 新增</button>
      <button class="btn sm" onclick="R.importData('${t.name}')">📥 导入</button>
      <button class="btn sm ok" onclick="R.exportTable('${t.name}')">⬇️ 导出</button>
      <button class="btn sm ghost" onclick="R.tableInfo('${t.name}')">⚙️ 结构</button>
    </div>
    <div class="filters ${Object.keys(App.filters).length ? 'on' : ''}" id="filters">${filterRow}
      <div class="fi" style="align-self:flex-end"><button class="btn sm" onclick="R.clearFilter()">清空筛选</button></div></div>
    ${App.sel.size ? `<div style="padding:8px 16px;background:#EFF6FF;border-bottom:1px solid var(--line2);display:flex;align-items:center;gap:10px">
       已选 <b>${App.sel.size}</b> 行 <button class="btn sm danger" onclick="R.delSelected()">删除所选</button>
       <button class="btn sm ghost" onclick="App.sel=new Set();R.renderGrid()">取消选择</button></div>` : ''}
    <div class="tbl-wrap" style="max-height:64vh;overflow:auto">
      <table class="grid"><thead><tr>
        <th style="width:34px"><input type="checkbox" onchange="R.selAll(this.checked)"></th>
        <th class="idx">ID</th>${head}<th class="act">操作</th></tr></thead>
        <tbody>${body || `<tr><td colspan="${cols.length + 3}" class="empty">没有数据</td></tr>`}</tbody></table>
    </div>
    <div class="pager">
      <span class="muted tiny">第 ${g.page}/${g.pages} 页 · 每页</span>
      <select style="width:74px" onchange="R.setSize(this.value)">
        ${[10, 20, 50, 100, 200].map(n => `<option ${n === App.size ? 'selected' : ''}>${n}</option>`).join('')}
      </select>
      <span class="spacer"></span>${pager.join('')}</div>`;
};
R.sortBy = c => { if (App.sort === c) App.dir = App.dir === 'asc' ? 'desc' : 'asc'; else { App.sort = c; App.dir = 'asc'; } R.loadRows(); };
R.goPage = p => { App.page = Math.max(1, p); R.loadRows(); };
R.setSize = n => { App.size = +n; App.page = 1; R.loadRows(); };
R.doSearch = v => { App.q = v || ''; App.page = 1; R.loadRows(); };
R.setFilter = (c, v) => { if (v) App.filters[c] = v; else delete App.filters[c]; clearTimeout(R._ft); R._ft = setTimeout(() => { App.page = 1; R.loadRows(); }, 350); };
R.clearFilter = () => { App.filters = {}; App.page = 1; R.loadRows(); };
R.toggleFilter = () => { const f = $('#filters'); f.classList.toggle('on'); };
R.selRow = (id, on) => { on ? App.sel.add(id) : App.sel.delete(id); R.renderGrid(); };
R.selAll = on => { App.sel = new Set(on ? App.grid.rows.map(r => r.id) : []); R.renderGrid(); };

R.editCell = (td, id, col, type) => {
  if ($( '.cell-input', td)) return;
  const span = $('span', td);
  const old = span.textContent;
  td.innerHTML = `<input class="cell-input" value="${esc(old)}">`;
  const inp = $('input', td);
  inp.focus(); inp.select();
  const save = async () => {
    const v = inp.value;
    td.innerHTML = `<span class="editable">${esc(v)}</span>`;
    if (v === old) return;
    try {
      await API.put(`/api/tables/${App.cur}/rows/${id}`, { [col]: v });
      UI.toast('已保存', 'ok'); R.loadRows();
    } catch (e) { UI.toast(e.message, 'err'); R.loadRows(); }
  };
  inp.onblur = save;
  inp.onkeydown = e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.onblur = null; td.innerHTML = `<span class="editable">${esc(old)}</span>`; } };
};

R.editRow = id => {
  const r = App.grid.rows.find(x => x.id === id);
  if (!r) return;
  R.rowForm(App.cur, App.grid.columns, r, id);
};
R.newRow = () => R.rowForm(App.cur, App.grid.columns, null, null);

R.rowForm = (table, cols, row, id) => {
  const body = cols.map(c => `<div>
    <label class="fl">${esc(c.label || c.name)}${c.required ? ' <span style="color:var(--err)">*</span>' : ''}
      <span class="muted tiny">（${c.type}）</span></label>
    <input data-c="${c.name}" value="${esc(cellVal(row && row[c.name]))}" ${c.required ? 'required' : ''}
      ${c.type === 'DATE' ? 'placeholder="2026-01-01"' : ''}></div>`).join('');
  UI.modal(id ? '编辑记录 #' + id : '新增记录',
    `<div class="fgrid">${body}</div>`,
    `<button class="btn" onclick="UI.closeModal()">取消</button>
     <button class="btn primary" id="rowok">保存</button>`);
  $('#rowok').onclick = async () => {
    const data = {};
    $$('#modal-body [data-c]').forEach(i => data[i.dataset.c] = i.value);
    try {
      if (id) await API.put(`/api/tables/${table}/rows/${id}`, data);
      else await API.post(`/api/tables/${table}/rows`, data);
      UI.closeModal(); UI.toast('已保存', 'ok');
      await App.boot(); R.loadRows();
    } catch (e) { UI.toast(e.message, 'err'); }
  };
};

R.delRow = id => UI.confirm(`确认删除 <b>#${id}</b> 这条记录？此操作不可撤销。`, async () => {
  await API.del(`/api/tables/${App.cur}/rows/${id}`);
  UI.toast('已删除'); await App.boot(); R.loadRows();
}, '删除', true);

R.delSelected = () => UI.confirm(`确认删除选中的 <b>${App.sel.size}</b> 条记录？此操作不可撤销。`, async () => {
  await API.post(`/api/tables/${App.cur}/rows-bulk-delete`, { ids: [...App.sel] });
  App.sel = new Set(); UI.toast('已删除'); await App.boot(); R.loadRows();
}, '删除', true);

R.exportTable = name => {
  const t = App.tables.find(x => x.name === name);
  UI.modal('导出「' + (t.label || name) + '」',
    `<div class="row">
      <button class="btn primary" onclick="location='/api/tables/${name}/export?format=csv'">📄 CSV（Excel 可开）</button>
      <button class="btn primary" onclick="location='/api/tables/${name}/export?format=xlsx'">📗 Excel (.xlsx)</button>
      <button class="btn primary" onclick="location='/api/tables/${name}/export?format=json'">🧩 JSON</button>
    </div>
    <div class="tiny muted" style="margin-top:14px">共 ${fmtNum(t.rows)} 条记录；导出会带上当前筛选条件（若有）。</div>`,
    '<button class="btn" onclick="UI.closeModal()">关闭</button>');
};

R.tableInfo = async name => {
  const t = await API.get('/api/tables/' + name);
  UI.modal('表结构：' + esc(t.label || name),
    `<div class="tiny muted" style="margin-bottom:10px">物理表名 <span class="mono">${esc(t.name)}</span> · 创建于 ${esc(t.created_at)} · 最后更新 ${esc(t.updated_at)}</div>
     <table class="grid"><thead><tr><th>字段</th><th>名称</th><th>类型</th><th>必填</th><th>说明</th><th class="act"></th></tr></thead>
     <tbody>${t.columns.map(c => `<tr><td class="mono">${esc(c.name)}</td><td>${esc(c.label)}</td>
       <td><span class="badge">${esc(c.type)}</span></td><td>${c.required ? '是' : '-'}</td>
       <td class="muted">${esc(c.note || '')}</td>
       <td class="act"><span class="link" style="color:var(--err)" onclick="R.dropCol('${t.name}','${c.name}')">删除</span></td></tr>`).join('')}</tbody></table>
     <div class="row" style="margin-top:16px">
       <input id="ncol-name" placeholder="字段名（英文，如 remark）">
       <input id="ncol-label" placeholder="中文名（如 备注）">
       <select id="ncol-type">${Object.keys({ TEXT: 1, INTEGER: 1, REAL: 1, NUMERIC: 1, DATE: 1, DATETIME: 1, BOOLEAN: 1 }).map(x => `<option>${x}</option>`).join('')}</select>
     </div>
     <button class="btn sm" style="margin-top:10px" onclick="R.addCol('${t.name}')">＋ 增加字段</button>`,
    '<button class="btn" onclick="UI.closeModal()">关闭</button>', true);
};
R.addCol = async table => {
  const name = $('#ncol-name').value.trim(), label = $('#ncol-label').value.trim(), type = $('#ncol-type').value;
  if (!name) return UI.toast('请填写字段名', 'err');
  try { await API.post(`/api/tables/${table}/columns`, { name, label, type }); UI.toast('已增加字段', 'ok'); UI.closeModal(); await App.boot(); R.loadRows(); }
  catch (e) { UI.toast(e.message, 'err'); }
};
R.dropCol = (table, col) => UI.confirm(`确认删除字段 <b class="mono">${col}</b>？该列数据会一并丢失。`, async () => {
  await API.del(`/api/tables/${table}/columns/${col}`);
  UI.closeModal(); UI.toast('已删除字段'); await App.boot(); R.loadRows();
}, '删除', true);

/* ---- 建表 ---- */
R.newTable = () => {
  const row = i => `<tr data-i="${i}">
    <td><input data-k="name" placeholder="字段名 英文 如 emp_no"></td>
    <td><input data-k="label" placeholder="中文名 如 工号"></td>
    <td><select data-k="type">${['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'DATE', 'DATETIME', 'BOOLEAN'].map(x => `<option>${x}</option>`).join('')}</select></td>
    <td style="text-align:center"><input type="checkbox" data-k="required" style="width:auto"></td>
    <td class="act"><span class="link" style="color:var(--err)" onclick="this.closest('tr').remove()">✕</span></td></tr>`;
  UI.modal('新建数据表',
    `<div class="fgrid">
      <div><label class="fl">表英文名（只能用字母/数字/下划线，如 orders）</label><input id="nt-name" placeholder="orders"></div>
      <div><label class="fl">表中文名</label><input id="nt-label" placeholder="销售订单"></div>
      <div class="full"><label class="fl">说明（可选）</label><input id="nt-note" placeholder="这张表是……"></div>
    </div>
    <div style="margin:16px 0 8px;font-weight:600">字段定义</div>
    <table class="grid"><thead><tr><th>字段名（英文）</th><th>中文名</th><th>类型</th><th>必填</th><th></th></tr></thead>
      <tbody id="nt-cols">${[0, 1, 2, 3].map(row).join('')}</tbody></table>
    <button class="btn sm" style="margin-top:10px" onclick="R.addFieldRow()">＋ 再加一个字段</button>`,
    '<button class="btn" onclick="UI.closeModal()">取消</button><button class="btn primary" id="ntok">创建</button>', true);
  R._fi = 4;
  $('#ntok').onclick = R.doCreateTable;
};
R.addFieldRow = () => {
  const tb = $('#nt-cols');
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input data-k="name"></td><td><input data-k="label"></td>
    <td><select data-k="type">${['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'DATE', 'DATETIME', 'BOOLEAN'].map(x => `<option>${x}</option>`).join('')}</select></td>
    <td style="text-align:center"><input type="checkbox" data-k="required" style="width:auto"></td>
    <td class="act"><span class="link" style="color:var(--err)" onclick="this.closest('tr').remove()">✕</span></td>`;
  tb.appendChild(tr);
};
R.doCreateTable = async () => {
  const name = $('#nt-name').value.trim(), label = $('#nt-label').value.trim();
  if (!name) return UI.toast('请填写表英文名', 'err');
  const columns = [];
  $$('#nt-cols tr').forEach(tr => {
    const g = k => ($(`[data-k="${k}"]`, tr) || {}).value;
    const n = (g('name') || '').trim();
    if (!n) return;
    columns.push({ name: n, label: (g('label') || '').trim() || n, type: g('type'), required: ($('[data-k="required"]', tr) || {}).checked });
  });
  if (!columns.length) return UI.toast('至少填写一个字段', 'err');
  try {
    await API.post('/api/tables', { name, label, note: $('#nt-note').value.trim(), columns });
    UI.closeModal(); UI.toast('表已创建', 'ok');
    await App.boot(); App.cur = name; App.go('tables');
  } catch (e) { UI.toast(e.message, 'err'); }
};

/* ---- 导入 ---- */
R.importData = target => {
  UI.modal('导入数据（CSV / Excel / JSON）',
    `<div class="drop" id="drop" onclick="$('#file').click()">
       <div style="font-size:28px">📥</div><div>点击选择文件，或把文件拖到这里</div>
       <div class="tiny" style="margin-top:6px">支持 .csv / .xlsx / .json，最大 50MB</div>
     </div>
     <input type="file" id="file" accept=".csv,.txt,.tsv,.xlsx,.xls,.json" style="display:none">
     <div id="imp-prev" style="margin-top:14px"></div>`,
    '<button class="btn" onclick="UI.closeModal()">关闭</button>', true);
  const drop = $('#drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); R.uploadFile(e.dataTransfer.files[0]); };
  $('#file').onchange = e => R.uploadFile(e.target.files[0]);
  R._target = target || null;
};
R.uploadFile = async f => {
  if (!f) return;
  UI.loading('正在解析文件');
  const fd = new FormData(); fd.append('file', f);
  try {
    const r = await fetch('/api/import/preview', { method: 'POST', body: fd });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    R._imp = j.data;
    R.renderImportPreview();
  } catch (e) { UI.toast(e.message, 'err'); UI.closeModal(); }
};
R.renderImportPreview = () => {
  const im = R._imp;
  const mode = R._target ? 'append' : 'new';
  const tOpts = App.tables.map(t => `<option value="${t.name}" ${R._target === t.name ? 'selected' : ''}>${esc(t.label)}（${t.name}）</option>`).join('');
  UI.modal('导入预览 · ' + esc(im.original),
    `<div class="tiny muted">共 <b>${im.total}</b> 行，识别到 ${im.headers.length} 列。确认映射后点「开始导入」。</div>
     <div class="row" style="margin:12px 0">
       <div><label class="fl">导入方式</label>
         <select id="im-mode" onchange="R.impMode(this.value)">
           <option value="new" ${mode === 'new' ? 'selected' : ''}>新建一张表</option>
           <option value="append" ${mode === 'append' ? 'selected' : ''}>追加到已有表</option>
         </select></div>
       <div><label class="fl">表名（英文）</label><input id="im-table" value="${R._target || 'imported_' + Date.now().toString().slice(-6)}" ${mode === 'append' ? 'disabled' : ''}></div>
       <div><label class="fl">表中文名</label><input id="im-label" value="${esc((im.original || '').replace(/\.[^.]+$/, ''))}"></div>
     </div>
     <div id="im-append" style="display:${mode === 'append' ? 'block' : 'none'}">
       <label class="fl">目标表</label><select id="im-target">${tOpts}</select></div>
     <div style="margin:14px 0 8px;font-weight:600">列映射</div>
     <table class="grid"><thead><tr><th>文件中的列</th><th>存入字段（英文）</th><th>显示名</th><th>类型</th></tr></thead>
       <tbody>${im.suggest.map((s, i) => `<tr>
         <td>${esc(s.from)}</td>
         <td><input data-i="${i}" data-k="name" value="${esc(s.name)}"></td>
         <td><input data-i="${i}" data-k="label" value="${esc(s.label)}"></td>
         <td><select data-i="${i}" data-k="type">${['TEXT', 'INTEGER', 'REAL', 'DATE', 'NUMERIC'].map(x => `<option ${x === s.type ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
       </tr>`).join('')}</tbody></table>
     <div style="margin-top:14px;font-weight:600">前 ${Math.min(5, im.sample.length)} 行预览</div>
     <div class="tbl-wrap"><table class="grid"><thead><tr>${im.headers.slice(0, 8).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
       <tbody>${im.sample.slice(0, 5).map(r => `<tr>${im.headers.slice(0, 8).map(h => `<td>${esc(r[h])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
    `<button class="btn" onclick="UI.closeModal()">取消</button>
     <button class="btn primary" id="imok">开始导入</button>`, true);
  $('#imok').onclick = R.doImport;
};
R.impMode = v => {
  $('#im-table').disabled = v === 'append';
  $('#im-append').style.display = v === 'append' ? 'block' : 'none';
};
R.doImport = async () => {
  const im = R._imp;
  const mode = $('#im-mode').value;
  const table = mode === 'append' ? $('#im-target').value : $('#im-table').value.trim();
  if (!table) return UI.toast('请填写表名', 'err');
  const map = {};
  $$('#modal-body [data-i]').forEach(i => {
    const k = i.dataset.k, n = i.dataset.i;
    (map[n] = map[n] || {});
    map[n][k] = i.value;
  });
  const columns = im.suggest.map((s, i) => ({ name: map[i].name, label: map[i].label, type: map[i].type, from: s.from }));
  UI.loading('正在写入数据库');
  try {
    const r = await API.post('/api/import/commit', { fileId: im.fileId, original: im.original, mode, table, label: $('#im-label').value.trim(), columns });
    UI.closeModal(); UI.toast(`已导入 ${r.inserted} 行`, 'ok');
    await App.boot(); App.cur = r.table; App.go('tables');
  } catch (e) { UI.toast(e.message, 'err'); }
};

/* ============ 3. 数据下载 ============ */
R.download = async () => {
  await App.needTables();
  const total = App.tables.reduce((s, t) => s + t.rows, 0);
  const rows = App.tables.map(t => `<tr>
    <td><b>${esc(t.label)}</b><div class="tiny muted mono">${esc(t.name)}</div></td>
    <td>${fmtNum(t.rows)}</td><td>${t.cols}</td><td class="muted tiny">${esc((t.note || '').slice(0, 30))}</td>
    <td class="act">
      <button class="btn sm" onclick="location='/api/tables/${t.name}/export?format=csv'">CSV</button>
      <button class="btn sm" onclick="location='/api/tables/${t.name}/export?format=xlsx'">Excel</button>
      <button class="btn sm" onclick="location='/api/tables/${t.name}/export?format=json'">JSON</button>
    </td></tr>`).join('') || `<tr><td colspan="5" class="empty">还没有数据表</td></tr>`;

  $('#view').innerHTML = `
  <div class="dl-hero">
    <div class="dl-card big">
      <div class="ic">📦</div><b>全量数据下载（ZIP）</b>
      <p>一次打包所有数据表：CSV + JSON + Excel + 数据字典 + SQLite 原始库文件，可直接归档或迁移。</p>
      <button class="btn" onclick="location='/api/export/all.zip'">⬇️ 下载全量数据包</button>
    </div>
    <div class="dl-card">
      <div class="ic">📗</div><b>全量 Excel 工作簿</b>
      <p>所有表放进一个 .xlsx，每张表一个 sheet，含冻结表头与筛选器。</p>
      <button class="btn primary" onclick="location='/api/export/all.xlsx'">⬇️ 下载 Excel</button>
    </div>
    <div class="dl-card">
      <div class="ic">💾</div><b>数据库文件备份</b>
      <p>下载原始 SQLite（hub.db），可用任何 SQLite 工具打开，或整体还原。</p>
      <button class="btn primary" onclick="location='/api/export/db'">⬇️ 下载 .db</button>
    </div>
  </div>
  <div class="card">
    <div class="card-h"><b>⬇️ 按表下载</b><span class="sub">共 ${App.tables.length} 张表 · ${fmtNum(total)} 条记录</span>
      <span class="spacer"></span>
      <button class="btn sm ok" onclick="location='/api/export/all.zip'">📦 全部打包下载</button></div>
    <div class="tbl-wrap"><table class="grid">
      <thead><tr><th>数据表</th><th style="width:90px">记录数</th><th style="width:70px">字段</th><th>说明</th><th class="act">下载</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
  </div>`;
};

/* ============ 4. SQL 控制台 ============ */
R.console = () => {
  $('#view').innerHTML = `
  <div class="card">
    <div class="card-h"><b>💻 SQL 查询控制台</b><span class="sub">只读查询，支持 SELECT / WITH / PRAGMA</span></div>
    <div class="card-b">
      <textarea class="sql-box" id="sql" placeholder="SELECT * FROM orders ORDER BY amount DESC LIMIT 20">SELECT * FROM orders ORDER BY amount DESC LIMIT 20</textarea>
      <div class="chips">
        ${[['订单金额 Top20', 'SELECT * FROM orders ORDER BY amount DESC LIMIT 20'],
           ['按部门统计人数与平均月薪', 'SELECT dept, COUNT(*) 人数, ROUND(AVG(salary)) 平均月薪 FROM employees GROUP BY dept ORDER BY 人数 DESC'],
           ['各客户等级合同额', 'SELECT level, COUNT(*) 客户数, ROUND(SUM(amount),2) 合同额万元 FROM customers GROUP BY level'],
           ['订单状态分布', 'SELECT status, COUNT(*) 数量, ROUND(SUM(amount)) 金额 FROM orders GROUP BY status ORDER BY 数量 DESC'],
           ['查看所有表', "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%';"]]
          .map((c, i) => `<span class="chip" onclick="R.sqlChip(${i})">${esc(c[0])}</span>`).join('')}
      </div>
      <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
        <button class="btn primary" onclick="R.runSQL()">▶ 运行查询</button>
        <button class="btn" onclick="R.exportSQL()">⬇️ 导出结果 CSV</button>
        <span class="muted tiny" id="sql-info"></span>
      </div>
      <div id="sql-res" style="margin-top:16px"></div>
    </div>
  </div>`;
  R._chips = ['SELECT * FROM orders ORDER BY amount DESC LIMIT 20',
    'SELECT dept, COUNT(*) 人数, ROUND(AVG(salary)) 平均月薪 FROM employees GROUP BY dept ORDER BY 人数 DESC',
    'SELECT level, COUNT(*) 客户数, ROUND(SUM(amount),2) 合同额万元 FROM customers GROUP BY level',
    'SELECT status, COUNT(*) 数量, ROUND(SUM(amount)) 金额 FROM orders GROUP BY status ORDER BY 数量 DESC',
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%';"];
};
R.sqlChip = i => { $('#sql').value = R._chips[i]; R.runSQL(); };
R.runSQL = async () => {
  const sql = $('#sql').value.trim();
  if (!sql) return;
  $('#sql-info').textContent = '执行中…';
  try {
    const r = await API.post('/api/query', { sql });
    R._sqlres = r.rows;
    const cols = r.rows.length ? Object.keys(r.rows[0]) : [];
    $('#sql-info').textContent = `${r.count} 行 · ${r.ms} ms`;
    $('#sql-res').innerHTML = `<div class="tbl-wrap" style="max-height:56vh;overflow:auto"><table class="grid">
      <thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${r.rows.slice(0, 500).map(row => `<tr>${cols.map(c => `<td>${esc(cellVal(row[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      ${r.count > 500 ? '<div class="tiny muted" style="margin-top:8px">仅显示前 500 行，导出 CSV 可获得全部结果</div>' : ''}`;
  } catch (e) { $('#sql-info').textContent = ''; $('#sql-res').innerHTML = `<div class="empty" style="color:var(--err)">${esc(e.message)}</div>`; }
};
R.exportSQL = () => {
  const rows = R._sqlres || [];
  if (!rows.length) return UI.toast('先运行一个查询', 'err');
  const cols = Object.keys(rows[0]);
  const csv = '\uFEFF' + [cols.join(',')].concat(rows.map(r => cols.map(c => {
    const v = String(cellVal(r[c])).replace(/"/g, '""');
    return /[",\n]/.test(v) ? '"' + v + '"' : v;
  }).join(','))).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = '查询结果.csv'; a.click();
};

/* ============ 5. 操作日志 ============ */
R.logs = async () => {
  const list = await API.get('/api/logs?limit=300');
  $('#view').innerHTML = `<div class="card">
    <div class="card-h"><b>📜 操作日志</b><span class="sub">最近 ${list.length} 条</span><span class="spacer"></span>
      <button class="btn sm danger" onclick="R.clearLogs()">清空日志</button></div>
    <div class="tbl-wrap" style="max-height:70vh;overflow:auto"><table class="grid">
      <thead><tr><th style="width:140px">时间</th><th style="width:90px">操作</th><th style="width:170px">对象</th><th>详情</th><th style="width:70px">级别</th></tr></thead>
      <tbody>${list.map(l => `<tr><td class="muted tiny mono">${esc(l.ts)}</td><td><b>${esc(l.action)}</b></td>
        <td class="mono tiny">${esc(l.target || '')}</td><td class="muted">${esc(l.detail || '')}</td>
        <td><span class="badge ${l.level === 'warn' ? 'y' : 'g'}">${l.level === 'warn' ? '重要' : '信息'}</span></td></tr>`).join('')
      || '<tr><td colspan="5" class="empty">暂无日志</td></tr>'}</tbody></table></div></div>`;
};
R.clearLogs = () => UI.confirm('确认清空全部操作日志？', async () => {
  await API.del('/api/logs'); UI.toast('已清空'); R.logs();
}, '清空', true);

/* ============ 6. 系统设置 ============ */
R.settings = async () => {
  const s = await API.get('/api/settings');
  const ov = await API.get('/api/overview');
  $('#view').innerHTML = `
  <div class="row" style="align-items:flex-start">
    <div class="card" style="flex:1;min-width:300px">
      <div class="card-h"><b>⚙️ 基本设置</b></div>
      <div class="card-b">
        <div style="margin-bottom:14px"><label class="fl">企业名称</label><input id="set-company" value="${esc(s.company)}"></div>
        <div style="margin-bottom:14px"><label class="fl">页脚文字</label><input id="set-footer" value="${esc(s.footer)}"></div>
        <button class="btn primary" onclick="R.saveSettings()">保存设置</button>
      </div>
    </div>
    <div class="card" style="flex:1;min-width:300px">
      <div class="card-h"><b>💾 数据库信息</b></div>
      <div class="card-b">
        <table class="grid"><tbody>
          <tr><td class="muted" style="width:110px">类型</td><td>SQLite（本地文件）</td></tr>
          <tr><td class="muted">数据表</td><td>${ov.tables} 张</td></tr>
          <tr><td class="muted">记录总数</td><td>${fmtNum(ov.records)} 条</td></tr>
          <tr><td class="muted">库体积</td><td>${fmtSize(ov.size)}</td></tr>
          <tr><td class="muted">备份下载</td><td><button class="btn sm" onclick="location='/api/export/db'">⬇️ 下载 .db</button>
            <button class="btn sm ok" onclick="location='/api/export/all.zip'">📦 全量 ZIP</button></td></tr>
        </tbody></table>
      </div>
    </div>
    <div class="card" style="flex:1;min-width:300px">
      <div class="card-h"><b style="color:var(--err)">⚠️ 危险操作</b></div>
      <div class="card-b">
        <div class="tiny muted" style="margin-bottom:12px">以下操作会直接删除数据且无法撤销，建议先「下载全量数据包」备份。</div>
        <button class="btn danger" onclick="R.clearDemo()" style="margin-bottom:10px;width:100%">🗑 清空示例数据（只删示例表）</button>
        <button class="btn danger" onclick="R.clearAll()" style="width:100%">☠️ 清空全部数据表</button>
      </div>
    </div>
  </div>`;
};
R.saveSettings = async () => {
  await API.put('/api/settings', { company: $('#set-company').value, footer: $('#set-footer').value });
  UI.toast('已保存', 'ok'); await App.boot();
};
R.clearDemo = () => UI.confirm('确认删除所有<b>示例数据表</b>（员工/客户/订单）？自建的表不受影响。', async () => {
  const r = await API.del('/api/demo');
  UI.toast('已删除 ' + r.dropped + ' 张示例表', 'ok');
  App.cur = null; await App.boot(); App.go('tables');
}, '删除', true);
R.clearAll = () => UI.confirm('确认<b style="color:var(--err)">清空全部数据表</b>？所有数据将永久丢失，无法撤销！', async () => {
  await API.del('/api/reset');
  UI.toast('已清空全部数据');
  App.cur = null; await App.boot(); App.go('tables');
}, '我确认清空', true);

/* ============ 启动 ============ */
window.R = R;
App.init();
