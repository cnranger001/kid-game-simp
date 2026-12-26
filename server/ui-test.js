/* 前端渲染测试（jsdom + 桩 fetch）：6 个页面能否正常渲染、交互函数是否齐全 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

const errs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errs.push('jsdomError: ' + e.message));
vc.on('error', (...a) => errs.push('error: ' + a.join(' ')));

const TABLES = [
  { name: 'employees', label: '员工档案', note: '示例', rows: 48, cols: 8, created_at: '2026-09-06 14:00', updated_at: '2026-09-06 14:00', seeded: 1 },
  { name: 'orders', label: '销售订单', note: '', rows: 120, cols: 9, created_at: '2026-09-06 14:00', updated_at: '2026-09-06 14:00', seeded: 1 }
];
const COLS = [
  { name: 'name', label: '姓名', type: 'TEXT', required: 0, note: '' },
  { name: 'salary', label: '月薪', type: 'REAL', required: 0, note: '' }
];
const ROWS = [{ id: 2, name: '李四', salary: 18000 }, { id: 1, name: '张三', salary: 20000 }];

function fakeFetch(url) {
  const p = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  const mk = d => Promise.resolve({ json: () => Promise.resolve({ ok: true, data: d }) });
  if (p === '/api/tables') return mk(TABLES);
  if (p === '/api/settings') return mk({ company: '示例科技有限公司', footer: '企业数据中台', types: [] });
  if (p === '/api/overview') return mk({
    tables: 2, records: 168, today: 0, size: 90112, list: TABLES,
    recent: [{ ts: '2026-09-06 14:00:00', action: '建表', target: 'employees', detail: '员工档案（8 个字段）', level: 'info' }]
  });
  if (/\/api\/tables\/[^/]+\/rows$/.test(p)) return mk({ rows: ROWS, total: 2, page: 1, size: 20, pages: 1, columns: COLS });
  if (/\/api\/tables\/[^/]+$/.test(p)) return mk({ name: 'employees', label: '员工档案', note: '', columns: COLS, created_at: 'x', updated_at: 'x' });
  if (p === '/api/logs') return mk([{ ts: '2026-09-06 14:00:00', action: '建表', target: 'employees', detail: '', level: 'info' }]);
  if (p === '/api/query') return mk({ rows: [{ a: 1 }], ms: 1, count: 1 });
  return mk({});
}

const dom = new JSDOM(html.replace('<script src="js/app.js"></script>', ''), {
  runScripts: 'dangerously', url: 'http://localhost:3000/', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) { w.fetch = fakeFetch; }
});
const w = dom.window;
const $ = id => w.document.getElementById(id);

let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (x !== undefined ? '  → ' + x : '')); } };

setTimeout(async () => {
  w.eval(appjs);
  await new Promise(r => setTimeout(r, 600));

  console.log('\n[启动]');
  t('无 JS 运行时错误', errs.length === 0, errs.slice(0, 3).join(' | '));
  t('侧边栏 6 个菜单', w.document.querySelectorAll('#nav .nav-item').length === 6);
  t('App / R / UI 已挂载', !!w.App && !!w.R && !!w.UI);

  console.log('\n[数据概览]');
  w.App.go('dashboard');
  await new Promise(r => setTimeout(r, 400));
  let v = $('view').textContent;
  t('显示 KPI 卡片', /数据表[\s\S]*数据记录总数[\s\S]*今日新增[\s\S]*数据库体积/.test(v), v.slice(0, 80));
  t('显示记录总数 168', v.includes('168'));
  t('显示各表分布', v.includes('员工档案') && v.includes('销售订单'));
  t('显示最近操作', v.includes('建表'));
  t('有「下载全部数据」入口', $('view').innerHTML.includes('/api/export/all.zip'));

  console.log('\n[数据表]');
  w.App.go('tables');
  await new Promise(r => setTimeout(r, 500));
  v = $('view').textContent;
  t('左侧表列表渲染', $('tbl-list').textContent.includes('员工档案'));
  t('右侧网格渲染', $('grid-card').innerHTML.includes('员工档案'));
  t('表头显示中文列名', $('grid-card').textContent.includes('姓名') && $('grid-card').textContent.includes('月薪'));
  t('数据行渲染', $('grid-card').textContent.includes('张三') && $('grid-card').textContent.includes('20000'));
  t('有分页器', $('grid-card').innerHTML.includes('pager'));
  t('有新增/导入/导出按钮', $('grid-card').innerHTML.includes('R.newRow') && $('grid-card').innerHTML.includes('R.exportTable'));

  console.log('\n[数据下载]');
  w.App.go('download');
  await new Promise(r => setTimeout(r, 400));
  v = $('view').innerHTML;
  t('全量 ZIP 入口', v.includes('/api/export/all.zip'));
  t('全量 Excel 入口', v.includes('/api/export/all.xlsx'));
  t('数据库文件入口', v.includes('/api/export/db'));
  t('按表下载含 CSV/Excel/JSON', v.includes('format=csv') && v.includes('format=xlsx') && v.includes('format=json'));

  console.log('\n[SQL 控制台]');
  w.App.go('console');
  await new Promise(r => setTimeout(r, 400));
  t('有 SQL 输入框', !!$('sql'));
  t('有常用查询 chips', $('view').innerHTML.includes('R.sqlChip'));
  w.R.sqlChip(0);
  await new Promise(r => setTimeout(r, 300));
  t('运行查询有结果', $('sql-res').textContent.length >= 0 && $('sql-info').textContent.includes('行'));

  console.log('\n[操作日志]');
  w.App.go('logs');
  await new Promise(r => setTimeout(r, 400));
  t('日志列表渲染', $('view').textContent.includes('建表'));

  console.log('\n[系统设置]');
  w.App.go('settings');
  await new Promise(r => setTimeout(r, 500));
  v = $('view').textContent;
  t('显示数据库信息', v.includes('SQLite') && v.includes('记录总数'));
  t('有清空示例数据', $('view').innerHTML.includes('R.clearDemo'));
  t('有清空全部数据', $('view').innerHTML.includes('R.clearAll'));

  console.log('\n[弹窗交互]');
  w.R.newTable();
  await new Promise(r => setTimeout(r, 200));
  t('建表弹窗打开', $('mask').classList.contains('on') && $('modal-title').textContent === '新建数据表');
  t('弹窗有字段定义行', w.document.querySelectorAll('#nt-cols tr').length === 4);
  w.R.addFieldRow();
  t('可增加字段行', w.document.querySelectorAll('#nt-cols tr').length === 5);
  w.UI.closeModal();
  t('弹窗可关闭', !$('mask').classList.contains('on'));
  w.R.exportTable('employees');
  await new Promise(r => setTimeout(r, 200));
  t('导出弹窗三种格式', $('modal-body').innerHTML.includes('format=csv') && $('modal-body').innerHTML.includes('format=xlsx') && $('modal-body').innerHTML.includes('format=json'));
  w.UI.closeModal();

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
}, 300);
