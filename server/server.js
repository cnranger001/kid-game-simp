/* 企业数据中台 - 服务端（零第三方依赖：node:http + node:sqlite） */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { App } = require('./lib/http');
const { parseCSV, stringifyCSV, stripBOM } = require('./lib/csv');
const { writeXlsx, readXlsx } = require('./lib/xlsx');
const { writeZip } = require('./lib/zip');
const D = require('./db');

const app = new App();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const ok = (res, data) => res.json({ ok: true, data });
const wrap = h => async (req, res) => { try { await h(req, res); } catch (e) { res.json({ ok: false, error: (e && e.message) || String(e) }); } };
const TYPES = ['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'DATE', 'DATETIME', 'BOOLEAN'];

app.static(path.join(__dirname, 'public'));

/* ---------------- 概览 ---------------- */
app.get('/api/overview', wrap(async (req, res) => ok(res, D.overview())));
app.get('/api/settings', wrap(async (req, res) => ok(res, {
  company: D.getSetting('company', '示例科技有限公司'),
  footer: D.getSetting('footer', '企业数据中台'),
  types: TYPES
})));
app.put('/api/settings', wrap(async (req, res) => {
  Object.keys(req.body || {}).forEach(k => { if (k !== 'types') D.setSetting(k, req.body[k]); });
  D.log('改设置', '', Object.keys(req.body || {}).join(','));
  ok(res, true);
}));

/* ---------------- 表管理 ---------------- */
app.get('/api/tables', wrap(async (req, res) => ok(res, D.listTables())));
app.post('/api/tables', wrap(async (req, res) => ok(res, D.createTable(req.body || {}))));
app.get('/api/tables/:name', wrap(async (req, res) => {
  const m = D.metaOf(req.params.name);
  if (!m) throw new Error('表不存在');
  ok(res, Object.assign({}, m, { columns: D.columnsOf(req.params.name) }));
}));
app.put('/api/tables/:name', wrap(async (req, res) => {
  const m = D.metaOf(req.params.name);
  if (!m) throw new Error('表不存在');
  const b = req.body || {};
  D.db.prepare('UPDATE _tables SET label=?, note=?, updated_at=? WHERE name=?')
    .run(b.label || m.label, b.note || '', D.now(), req.params.name);
  D.log('改表信息', req.params.name, b.label || m.label);
  ok(res, D.metaOf(req.params.name));
}));
app.delete('/api/tables/:name', wrap(async (req, res) => { D.dropTable(req.params.name); ok(res, true); }));
app.post('/api/tables/:name/columns', wrap(async (req, res) => {
  D.addColumn(req.params.name, req.body || {});
  ok(res, D.columnsOf(req.params.name));
}));
app.delete('/api/tables/:name/columns/:col', wrap(async (req, res) => {
  D.dropColumn(req.params.name, req.params.col);
  ok(res, D.columnsOf(req.params.name));
}));

/* ---------------- 行数据 ---------------- */
const rowQuery = req => ({
  page: req.query.page, size: req.query.size, q: req.query.q,
  sort: req.query.sort, dir: req.query.dir,
  filters: (() => { try { return req.query.filters ? JSON.parse(req.query.filters) : {}; } catch (e) { return {}; } })()
});
app.get('/api/tables/:name/rows', wrap(async (req, res) => ok(res, D.selectRows(req.params.name, rowQuery(req)))));
app.post('/api/tables/:name/rows', wrap(async (req, res) => ok(res, { id: D.insertRow(req.params.name, req.body || {}) })));
app.put('/api/tables/:name/rows/:id', wrap(async (req, res) => ok(res, { changes: D.updateRow(req.params.name, req.params.id, req.body || {}) })));
app.delete('/api/tables/:name/rows/:id', wrap(async (req, res) => ok(res, { deleted: D.deleteRows(req.params.name, req.params.id) })));
app.post('/api/tables/:name/rows-bulk-delete', wrap(async (req, res) => ok(res, { deleted: D.deleteRows(req.params.name, (req.body || {}).ids || []) })));

/* ---------------- 导出 ---------------- */
function fileRes(res, filename, type) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
  });
}
function tableData(name, req) {
  const cols = D.columnsOf(name);
  return { cols, rows: D.allRows(name, rowQuery(req || { query: {} })) };
}
function sendCSV(res, file, cols, rows) {
  const head = cols.map(c => c.label || c.name);
  const data = rows.map(r => cols.map(c => (r[c.name] === null || r[c.name] === undefined ? '' : r[c.name])));
  fileRes(res, file + '.csv', 'text/csv; charset=utf-8');
  res.end('\uFEFF' + stringifyCSV([head].concat(data)));
}

app.get('/api/tables/:name/export', wrap(async (req, res) => {
  const m = D.metaOf(req.params.name);
  if (!m) throw new Error('表不存在');
  const file = m.label || req.params.name;
  const fmt = (req.query.format || 'csv').toLowerCase();
  const { cols, rows } = tableData(req.params.name, req);
  if (fmt === 'json') {
    fileRes(res, file + '.json', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({
      table: req.params.name, label: m.label, note: m.note, exported_at: D.now(), count: rows.length,
      columns: cols.map(c => ({ name: c.name, label: c.label, type: c.type, required: !!c.required })),
      rows
    }, null, 2));
  }
  if (fmt === 'xlsx') {
    const head = cols.map(c => c.label || c.name);
    const data = [head].concat(rows.map(r => cols.map(c => (r[c.name] === null || r[c.name] === undefined ? '' : r[c.name]))));
    fileRes(res, file + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.end(writeXlsx([{ name: file.slice(0, 31), data, widths: cols.map(() => 18) }]));
  }
  sendCSV(res, file, cols, rows);
}));

const sheetOf = t => {
  const cols = D.columnsOf(t.name);
  const rows = D.allRows(t.name);
  const data = [cols.map(c => c.label || c.name)]
    .concat(rows.map(r => cols.map(c => (r[c.name] === null || r[c.name] === undefined ? '' : r[c.name]))));
  return { name: String(t.label || t.name).slice(0, 31), data, widths: cols.map(() => 18) };
};

app.get('/api/export/all.xlsx', wrap(async (req, res) => {
  const tables = D.listTables();
  if (!tables.length) throw new Error('还没有任何数据表');
  fileRes(res, '企业数据中台_全量数据.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.end(writeXlsx(tables.map(sheetOf)));
}));

app.get('/api/export/all.zip', wrap(async (req, res) => {
  const tables = D.listTables();
  const files = [];
  const dict = { exported_at: D.now(), database: path.basename(D.DB_PATH), tables: [] };
  let total = 0;
  tables.forEach(t => {
    const cols = D.columnsOf(t.name);
    const rows = D.allRows(t.name);
    total += rows.length;
    const head = cols.map(c => c.label || c.name);
    const body = rows.map(r => cols.map(c => (r[c.name] === null || r[c.name] === undefined ? '' : r[c.name])));
    files.push({ name: `csv/${t.label || t.name}.csv`, data: '\uFEFF' + stringifyCSV([head].concat(body)) });
    files.push({
      name: `json/${t.name}.json`, data: JSON.stringify({
        table: t.name, label: t.label, note: t.note, count: rows.length,
        columns: cols.map(c => ({ name: c.name, label: c.label, type: c.type, required: !!c.required })),
        rows
      }, null, 2)
    });
    dict.tables.push({
      table: t.name, label: t.label, note: t.note, rows: rows.length,
      created_at: t.created_at, updated_at: t.updated_at,
      columns: cols.map(c => ({ name: c.name, label: c.label, type: c.type, required: !!c.required, note: c.note }))
    });
  });
  files.push({ name: '数据字典.json', data: JSON.stringify(dict, null, 2) });
  files.push({
    name: 'README.txt', data:
      `企业数据中台 - 全量数据包\n导出时间：${D.now()}\n数据表：${tables.length} 张，共 ${total} 条记录\n\n` +
      tables.map(t => `  · ${t.label}（${t.name}）  ${t.rows} 条`).join('\n') +
      `\n\n目录说明：\n  csv/              每张表一个 CSV（带 BOM，Excel 双击打开中文不乱码）\n` +
      `  json/             每张表一个 JSON（含字段定义与完整数据）\n` +
      `  全量数据.xlsx      所有表合并成一个 Excel，一张表一个 sheet\n` +
      `  数据字典.json      全部表结构说明（字段名/中文名/类型/必填）\n` +
      `  数据库备份/        SQLite 原始库文件，可用任何 SQLite 工具打开或还原\n`
  });
  if (tables.length) files.push({ name: '全量数据.xlsx', data: writeXlsx(tables.map(sheetOf)) });
  D.checkpoint();
  files.push({ name: `数据库备份/${path.basename(D.DB_PATH)}`, data: fs.readFileSync(D.DB_PATH) });
  D.log('导出全部', 'ALL', `${tables.length} 张表 / ${total} 条`);
  fileRes(res, '企业数据中台_全量数据包.zip', 'application/zip');
  res.end(writeZip(files));
}));

app.get('/api/export/db', wrap(async (req, res) => {
  D.checkpoint();
  fileRes(res, `hub_${D.now().replace(/[: ]/g, '-')}.db`, 'application/octet-stream');
  fs.createReadStream(D.DB_PATH).pipe(res);
  D.log('下载数据库', path.basename(D.DB_PATH), '');
}));

/* ---------------- 导入 ---------------- */
const TMP = path.join(os.tmpdir(), 'edh-upload');
fs.mkdirSync(TMP, { recursive: true });

function rowsFromFile(file, original) {
  const ext = path.extname(original || '').toLowerCase();
  const buf = fs.readFileSync(file);
  if (['.csv', '.txt', '.tsv'].includes(ext)) {
    return parseCSV(buf.toString('utf8'), { columns: true });
  }
  if (ext === '.json') {
    const j = JSON.parse(stripBOM(buf.toString('utf8')));
    return Array.isArray(j) ? j : (j.rows || []);
  }
  if (['.xlsx', '.xlsm'].includes(ext)) return readXlsx(buf);
  throw new Error('不支持的文件类型：' + (ext || '未知') + '（请上传 .csv / .xlsx / .json）');
}
function inferType(vals) {
  const v = vals.filter(x => x !== '' && x !== null && x !== undefined).map(String);
  if (!v.length) return 'TEXT';
  if (v.every(x => /^-?\d+$/.test(x))) return 'INTEGER';
  if (v.every(x => /^-?\d+(\.\d+)?$/.test(x))) return 'REAL';
  if (v.every(x => /^\d{4}-\d{1,2}-\d{1,2}$/.test(x))) return 'DATE';
  return 'TEXT';
}

app.post('/api/import/preview', wrap(async (req, res) => {
  const f = (req.files || [])[0];
  if (!f) throw new Error('没有收到文件');
  const fileId = 'f' + Date.now() + Math.random().toString(36).slice(2, 7);
  const tmp = path.join(TMP, fileId);
  fs.writeFileSync(tmp, f.data);
  const rows = rowsFromFile(tmp, f.filename);
  if (!rows.length) { try { fs.unlinkSync(tmp); } catch (e) { } throw new Error('文件里没有数据'); }
  const headers = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(Boolean);
  ok(res, {
    fileId, original: f.filename, total: rows.length, headers,
    sample: rows.slice(0, 5),
    suggest: headers.map((h, i) => ({ from: h, name: 'col_' + (i + 1), label: h, type: inferType(rows.slice(0, 200).map(r => r[h])) }))
  });
}));

app.post('/api/import/commit', wrap(async (req, res) => {
  const b = req.body || {};
  const file = path.join(TMP, String(b.fileId || ''));
  if (!b.fileId || !fs.existsSync(file)) throw new Error('上传文件已过期，请重新选择');
  const rows = rowsFromFile(file, b.original || '');
  const cols = (b.columns || []).filter(c => c && c.name);
  if (!cols.length) throw new Error('没有可导入的字段');
  if (b.mode === 'new') D.createTable({ name: b.table, label: b.label || b.table, note: b.note || '', columns: cols });
  const data = rows.map(r => {
    const o = {};
    cols.forEach(c => { o[c.name] = c.from ? r[c.from] : ''; });
    return o;
  }).filter(o => Object.values(o).some(v => v !== '' && v !== null && v !== undefined));
  const n = D.insertMany(b.table, data);
  try { fs.unlinkSync(file); } catch (e) { }
  ok(res, { inserted: n, table: b.table });
}));

/* ---------------- SQL 控制台（只读） ---------------- */
app.post('/api/query', wrap(async (req, res) => {
  let sql = String((req.body || {}).sql || '').trim();
  if (!sql) throw new Error('请输入 SQL');
  sql = sql.replace(/;+\s*$/, '');
  if (sql.includes(';')) throw new Error('一次只能执行一条语句');
  const head = sql.split(/[\s(]+/)[0].toUpperCase();
  if (!['SELECT', 'WITH', 'PRAGMA', 'EXPLAIN'].includes(head)) {
    throw new Error('安全限制：控制台只允许 SELECT / WITH / PRAGMA / EXPLAIN，写操作请在界面上完成');
  }
  const t0 = Date.now();
  const rows = D.db.prepare(sql).all();
  ok(res, { rows, ms: Date.now() - t0, count: rows.length });
}));

/* ---------------- 日志 / 危险操作 ---------------- */
app.get('/api/logs', wrap(async (req, res) => ok(res, D.logs(req.query.limit, req.query.level))));
app.delete('/api/logs', wrap(async (req, res) => {
  D.db.exec('DELETE FROM _logs'); D.log('清空日志', '', '', 'warn'); ok(res, true);
}));
app.delete('/api/demo', wrap(async (req, res) => {
  const names = D.listTables().filter(t => t.seeded).map(t => t.name);
  names.forEach(n => D.dropTable(n));
  ok(res, { dropped: names.length });
}));
app.delete('/api/reset', wrap(async (req, res) => {
  const names = D.listTables().map(t => t.name);
  names.forEach(n => D.dropTable(n));
  D.db.exec('DELETE FROM _logs');
  D.log('清空全部数据', '', names.length + ' 张表', 'warn');
  ok(res, { dropped: names.length });
}));

/* ---------------- 启动 ---------------- */
try {
  if (require('./seed').run()) console.log('已写入示例数据（可在「系统设置」里一键清空）');
} catch (e) { console.error('示例数据写入失败：', e.message); }

app.listen(PORT, HOST, () => {
  console.log('──────────────────────────────────────────');
  console.log('  企业数据中台已启动');
  console.log('  访问地址: http://localhost:' + PORT);
  console.log('  数据库:   ' + D.DB_PATH);
  console.log('──────────────────────────────────────────');
});
