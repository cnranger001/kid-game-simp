/* 冒烟测试：跑通所有接口（含 Excel / ZIP 生成与回读） */
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const fs = require('fs');
const path = require('path');
const { writeXlsx, readXlsx } = require('./lib/xlsx');
const { readZip } = require('./lib/zip');

let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (x !== undefined ? '  → ' + x : '')); } };

async function api(u, opt) {
  const r = await fetch(BASE + u, opt);
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) return r.json();
  return { _buf: Buffer.from(await r.arrayBuffer()), _status: r.status };
}
const J = (u, opt) => api(u, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opt));

function multipart(field, filename, content) {
  const b = '----edh' + Date.now();
  const part = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
      `Content-Type: text/csv\r\n\r\n`),
    Buffer.from(content, 'utf8'),
    Buffer.from(`\r\n--${b}--\r\n`)
  ]);
  return { body: part, type: `multipart/form-data; boundary=${b}` };
}

async function cleanup() {
  for (const n of ['smoke_tbl', 'imp_smoke']) {
    try { await api('/api/tables/' + n, { method: 'DELETE' }); } catch (e) { }
  }
}

(async () => {
  await cleanup();
  console.log('\n[概览 / 表结构]');
  const ov = await api('/api/overview');
  t('概览返回成功', ov.ok, JSON.stringify(ov).slice(0, 120));
  t('有 3 张示例表', ov.data.tables === 3, ov.data.tables);
  t('记录总数 = 48+36+120', ov.data.records === 204, ov.data.records);
  t('最近日志有内容', ov.data.recent.length > 0);

  const tables = (await api('/api/tables')).data;
  t('表列表含 员工档案', tables.some(x => x.label === '员工档案'));
  t('员工档案 48 条', tables.find(x => x.name === 'employees').rows === 48);

  console.log('\n[查询 / 分页 / 搜索 / 排序]');
  let r = await api('/api/tables/employees/rows?page=1&size=10');
  t('分页返回 10 行', r.data.rows.length === 10);
  t('总页数 5', r.data.pages === 5, r.data.pages);
  t('带出字段定义', r.data.columns.length === 8);
  r = await api('/api/tables/employees/rows?size=5&sort=salary&dir=desc');
  t('按月薪倒序', r.data.rows[0].salary >= r.data.rows[4].salary);
  r = await api('/api/tables/employees/rows?q=' + encodeURIComponent('研发部'));
  t('全表搜索有结果', r.data.total > 0 && r.data.total < 48, r.data.total);
  r = await api('/api/tables/employees/rows?filters=' + encodeURIComponent(JSON.stringify({ dept: '财务部' })));
  t('列筛选生效', r.data.total > 0 && r.data.rows.every(x => x.dept === '财务部'), r.data.total);

  console.log('\n[增删改]');
  let ins = await J('/api/tables/employees/rows', {
    method: 'POST', body: JSON.stringify({ emp_no: 'E9999', name: '测试员', dept: '测试部', position: '专员', city: '北京', salary: 12345, hired_at: '2026-09-06', active: '在职' })
  });
  t('新增记录成功', ins.ok && ins.data.id > 0, JSON.stringify(ins));
  const newId = ins.data.id;
  let up = await J('/api/tables/employees/rows/' + newId, { method: 'PUT', body: JSON.stringify({ salary: 23456 }) });
  t('修改记录成功', up.ok && up.data.changes === 1);
  r = await api('/api/tables/employees/rows?filters=' + encodeURIComponent(JSON.stringify({ emp_no: 'E9999' })));
  t('修改已落库', r.data.rows[0].salary === 23456, r.data.rows[0].salary);
  let del = await J('/api/tables/employees/rows/' + newId, { method: 'DELETE' });
  t('删除记录成功', del.ok && del.data.deleted === 1);

  console.log('\n[建表 / 字段]');
  let ct = await J('/api/tables', {
    method: 'POST', body: JSON.stringify({
      name: 'smoke_tbl', label: '冒烟测试表', note: '测试用',
      columns: [{ name: 'title', label: '标题', type: 'TEXT', required: 1 }, { name: 'cnt', label: '数量', type: 'INTEGER' }]
    })
  });
  t('建表成功', ct.ok, JSON.stringify(ct));
  let ac = await J('/api/tables/smoke_tbl/columns', { method: 'POST', body: JSON.stringify({ name: 'remark', label: '备注', type: 'TEXT' }) });
  t('加字段成功', ac.ok);
  t('加字段后 3 个', (await api('/api/tables/smoke_tbl')).data.columns.length === 3,
    (await api('/api/tables/smoke_tbl')).data.columns.length);
  let dc = await api('/api/tables/smoke_tbl/columns/remark', { method: 'DELETE' });
  t('删字段成功', dc.ok);
  t('删字段后回到 2 个', (await api('/api/tables/smoke_tbl')).data.columns.length === 2,
    (await api('/api/tables/smoke_tbl')).data.columns.length);
  const req1 = await J('/api/tables/smoke_tbl/rows', { method: 'POST', body: JSON.stringify({ cnt: 1 }) });
  t('必填校验拦截（缺 title）', req1.ok === false, JSON.stringify(req1));

  console.log('\n[导入 CSV]');
  const csv = '姓名,部门,月薪\n张三,研发部,20000\n李四,"市场, 部",18000\n王五,财务部,15000\n';
  const mp = multipart('file', '人员.csv', csv);
  let pv = await fetch(BASE + '/api/import/preview', { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body }).then(r => r.json());
  t('导入预览成功', pv.ok, JSON.stringify(pv).slice(0, 160));
  t('识别到 3 列', pv.data && pv.data.headers.length === 3, JSON.stringify(pv.data && pv.data.headers));
  t('识别出 3 行', pv.data && pv.data.total === 3, pv.data && pv.data.total);
  t('带引号的逗号解析正确', pv.data && pv.data.sample[1]['部门'] === '市场, 部', pv.data && pv.data.sample[1]['部门']);
  let cm = await J('/api/import/commit', {
    method: 'POST', body: JSON.stringify({
      fileId: pv.data.fileId, original: pv.data.original, mode: 'new', table: 'imp_smoke', label: '导入测试表',
      columns: [{ name: 'name', label: '姓名', type: 'TEXT', from: '姓名' },
      { name: 'dept', label: '部门', type: 'TEXT', from: '部门' },
      { name: 'salary', label: '月薪', type: 'INTEGER', from: '月薪' }]
    })
  });
  t('导入写入成功', cm.ok && cm.data.inserted === 3, JSON.stringify(cm));
  r = await api('/api/tables/imp_smoke/rows');
  const impNames = r.data.rows.map(x => x.name).sort().join(',');
  t('导入数据可读（3 行）', r.data.rows.length === 3 && impNames === '张三,李四,王五', impNames);
  t('薪资按 INTEGER 存', r.data.rows.every(x => typeof x.salary === 'number'), JSON.stringify(r.data.rows[0]));

  console.log('\n[导出]');
  let e1 = await api('/api/tables/employees/export?format=csv');
  const csvTxt = e1._buf.toString('utf8');
  t('CSV 导出有 BOM', csvTxt.charCodeAt(0) === 0xFEFF);
  t('CSV 含中文表头', csvTxt.includes('工号') && csvTxt.includes('姓名'));
  t('CSV 行数 = 49', csvTxt.trim().split(/\r?\n/).length === 49, csvTxt.trim().split(/\r?\n/).length);
  const j = await api('/api/tables/employees/export?format=json');   // JSON 响应会被自动解析
  t('JSON 导出结构正确', j.count === 48 && j.columns.length === 8 && j.rows.length === 48,
    j.count + '/' + (j.columns || []).length + '/' + (j.rows || []).length);
  let e3 = await api('/api/tables/employees/export?format=xlsx');
  t('XLSX 是合法 zip', e3._buf.slice(0, 2).toString() === 'PK');
  const back = readXlsx(e3._buf);
  t('XLSX 回读 48 行', back.length === 48, back.length);
  t('XLSX 回读内容正确', back[0]['姓名'] && back[0]['部门'] === back[0]['部门'], JSON.stringify(back[0]));

  console.log('\n[全量下载]');
  let z = await api('/api/export/all.zip');
  t('全量 ZIP 生成成功', z._buf && z._buf.slice(0, 2).toString() === 'PK', z._status);
  fs.writeFileSync(path.join(__dirname, 'data', '_smoke.zip'), z._buf);
  const zf = readZip(z._buf);
  const names = Object.keys(zf);
  t('ZIP 含 csv/ 目录', names.some(n => n.startsWith('csv/')), names.slice(0, 8).join(' | '));
  t('ZIP 含 json/ 目录', names.some(n => n.startsWith('json/')));
  t('ZIP 含数据字典', names.includes('数据字典.json'));
  t('ZIP 含全量 Excel', names.includes('全量数据.xlsx'));
  t('ZIP 含数据库备份', names.some(n => n.endsWith('hub.db')));
  const inner = readXlsx(zf['全量数据.xlsx']);
  t('包内 Excel 可读', inner.length > 0, inner.length && JSON.stringify(inner[0]).slice(0, 80));
  let x1 = await api('/api/export/all.xlsx');
  t('全量 Excel 单独下载', x1._buf.slice(0, 2).toString() === 'PK');
  const sheets = readZip(x1._buf);
  t('全量 Excel 有多张 sheet', Object.keys(sheets).filter(k => /sheet\d+\.xml/.test(k)).length >= 4,
    Object.keys(sheets).filter(k => /sheet\d+\.xml/.test(k)).length);
  let db1 = await api('/api/export/db');
  t('数据库文件可下载', db1._buf.length > 5000, db1._buf.length);

  console.log('\n[SQL 控制台]');
  let sq = await J('/api/query', { method: 'POST', body: JSON.stringify({ sql: 'SELECT dept, COUNT(*) n FROM employees GROUP BY dept ORDER BY n DESC' }) });
  t('查询返回分组结果', sq.ok && sq.data.rows.length > 1, JSON.stringify(sq).slice(0, 120));
  let bad = await J('/api/query', { method: 'POST', body: JSON.stringify({ sql: 'DROP TABLE employees' }) });
  t('写操作被拦截', bad.ok === false, JSON.stringify(bad));
  let bad2 = await J('/api/query', { method: 'POST', body: JSON.stringify({ sql: 'SELECT 1; DROP TABLE employees' }) });
  t('多语句被拦截', bad2.ok === false);

  console.log('\n[日志 / 清理]');
  let lg = await api('/api/logs?limit=200');
  t('日志有记录', lg.data.length > 5, lg.data.length);
  t('日志含建表动作', lg.data.some(l => l.action === '建表'));
  await api('/api/tables/smoke_tbl', { method: 'DELETE' });
  await api('/api/tables/imp_smoke', { method: 'DELETE' });
  const after = (await api('/api/tables')).data;
  t('测试表已清理', after.length === 3, after.map(x => x.name).join(','));

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
