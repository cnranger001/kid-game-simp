/* 数据层：SQLite（Node 内置 node:sqlite，无需安装任何依赖）+ 元数据字典 + 审计日志 */
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.HUB_DB || path.join(__dirname, 'data', 'hub.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
try { db.exec('PRAGMA journal_mode = WAL'); } catch (e) { }
try { db.exec('PRAGMA foreign_keys = ON'); } catch (e) { }

/* ---------------- 基础工具 ---------------- */
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const SYS_COLUMNS = ['id', '_created_at', '_updated_at'];

function assertName(n) {
  if (typeof n !== 'string' || !NAME_RE.test(n) || n.startsWith('_')) {
    throw new Error('名称不合法（只能用字母/数字/下划线，且不能以下划线开头）：' + n);
  }
  return n;
}
const TYPE_MAP = {
  TEXT: 'TEXT', INTEGER: 'INTEGER', REAL: 'REAL', NUMERIC: 'NUMERIC',
  DATE: 'TEXT', DATETIME: 'TEXT', BOOLEAN: 'INTEGER'
};
const sqlType = t => TYPE_MAP[String(t || '').toUpperCase()] || 'TEXT';
/* 入库时间统一使用本地时间（YYYY-MM-DD HH:MM:SS），优先采用 UI 传来的本地时间；
   toISOString() 返回 UTC，不可直接写库。 */
function now(clientTime){
  if(typeof clientTime === 'string'){
    const s = clientTime.trim();
    if(/[Zz]$|[+-]\d{2}:?\d{2}$/.test(s)){
      const d = new Date(s);
      if(!isNaN(d.getTime())) return now(d);
    }else{
      const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(s);
      if(m) return m[1] + ' ' + (m[2].length === 5 ? m[2] + ':00' : m[2]);
    }
  }
  const d = (clientTime instanceof Date) ? clientTime : new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
       + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
const q = id => '"' + String(id).replace(/"/g, '""') + '"';
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const exec = sql => db.exec(sql);
function tx(fn) {
  exec('BEGIN');
  try { const r = fn(); exec('COMMIT'); return r; }
  catch (e) { try { exec('ROLLBACK'); } catch (x) { } throw e; }
}

/* ---------------- 元数据 ---------------- */
exec(`
CREATE TABLE IF NOT EXISTS _tables(
  name TEXT PRIMARY KEY, label TEXT, note TEXT,
  created_at TEXT, updated_at TEXT, seeded INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS _columns(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT, name TEXT, label TEXT, type TEXT,
  required INTEGER DEFAULT 0, note TEXT, ord INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS _logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT, action TEXT, target TEXT, detail TEXT, level TEXT DEFAULT 'info'
);
CREATE TABLE IF NOT EXISTS _settings(key TEXT PRIMARY KEY, value TEXT);
`);

function log(action, target, detail, level) {
  run('INSERT INTO _logs(ts,action,target,detail,level) VALUES(?,?,?,?,?)',
    now(), action, target || '', detail || '', level || 'info');
}

/* ---------------- 表结构读写 ---------------- */
const columnsOf = t => all('SELECT * FROM _columns WHERE table_name=? ORDER BY ord, id', t);
const metaOf = t => one('SELECT * FROM _tables WHERE name=?', t) || null;
const tableExists = t => !!metaOf(t);

function listTables() {
  return all('SELECT * FROM _tables ORDER BY created_at, name').map(t => ({
    name: t.name, label: t.label || t.name, note: t.note || '',
    rows: one(`SELECT COUNT(*) c FROM ${q(t.name)}`).c,
    cols: columnsOf(t.name).length,
    created_at: t.created_at, updated_at: t.updated_at, seeded: !!t.seeded
  }));
}

function createTable({ name, label, note, columns, seeded }) {
  assertName(name);
  if (tableExists(name)) throw new Error('表已存在：' + name);
  if (!Array.isArray(columns) || !columns.length) throw new Error('至少需要一个字段');
  const seen = new Set();
  const defs = columns.map((c, i) => {
    assertName(c.name);
    if (SYS_COLUMNS.indexOf(c.name) >= 0) throw new Error('字段名保留：' + c.name);
    if (seen.has(c.name)) throw new Error('字段重复：' + c.name);
    seen.add(c.name);
    return {
      name: c.name, label: c.label || c.name, type: sqlType(c.type),
      required: c.required ? 1 : 0, note: c.note || '', ord: i
    };
  });
  const ddl = `CREATE TABLE ${q(name)}(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ${defs.map(d => `${q(d.name)} ${d.type}${d.required ? ' NOT NULL' : ''}`).join(',\n    ')},
    _created_at TEXT, _updated_at TEXT)`;
  tx(() => {
    exec(ddl);
    run('INSERT INTO _tables(name,label,note,created_at,updated_at,seeded) VALUES(?,?,?,?,?,?)',
      name, label || name, note || '', now(), now(), seeded ? 1 : 0);
    const ins = db.prepare('INSERT INTO _columns(table_name,name,label,type,required,note,ord) VALUES(?,?,?,?,?,?,?)');
    defs.forEach(d => ins.run(name, d.name, d.label, d.type, d.required, d.note, d.ord));
  });
  log('建表', name, `${label || name}（${defs.length} 个字段）`);
  return metaOf(name);
}

function dropTable(name) {
  const m = metaOf(name);
  if (!m) throw new Error('表不存在：' + name);
  tx(() => {
    exec(`DROP TABLE ${q(name)}`);
    run('DELETE FROM _tables WHERE name=?', name);
    run('DELETE FROM _columns WHERE table_name=?', name);
  });
  log('删表', name, m.label || name, 'warn');
}

function addColumn(table, c) {
  assertName(table); assertName(c.name);
  if (!metaOf(table)) throw new Error('表不存在');
  if (SYS_COLUMNS.indexOf(c.name) >= 0) throw new Error('字段名保留：' + c.name);
  if (columnsOf(table).some(x => x.name === c.name)) throw new Error('字段已存在：' + c.name);
  const type = sqlType(c.type);
  exec(`ALTER TABLE ${q(table)} ADD COLUMN ${q(c.name)} ${type}`);
  run('INSERT INTO _columns(table_name,name,label,type,required,note,ord) VALUES(?,?,?,?,?,?,?)',
    table, c.name, c.label || c.name, type, 0, c.note || '', columnsOf(table).length);
  run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  log('加字段', table + '.' + c.name, c.label || c.name);
}

function dropColumn(table, col) {
  if (!metaOf(table)) throw new Error('表不存在');
  const cs = columnsOf(table);
  if (cs.length <= 1) throw new Error('至少要保留一个字段');
  if (!cs.some(x => x.name === col)) throw new Error('字段不存在');
  const keep = cs.filter(x => x.name !== col);
  const defs = keep.map(x => `${q(x.name)} ${x.type}${x.required ? ' NOT NULL' : ''}`).join(', ');
  const cols = keep.map(x => q(x.name)).join(',');
  tx(() => {
    exec(`ALTER TABLE ${q(table)} RENAME TO ${q(table + '__old')}`);
    exec(`CREATE TABLE ${q(table)}(id INTEGER PRIMARY KEY AUTOINCREMENT, ${defs}, _created_at TEXT, _updated_at TEXT)`);
    exec(`INSERT INTO ${q(table)}(id, ${cols}, _created_at, _updated_at)
          SELECT id, ${cols}, _created_at, _updated_at FROM ${q(table + '__old')}`);
    exec(`DROP TABLE ${q(table + '__old')}`);
    run('DELETE FROM _columns WHERE table_name=?', table);
    const ins = db.prepare('INSERT INTO _columns(table_name,name,label,type,required,note,ord) VALUES(?,?,?,?,?,?,?)');
    keep.forEach((x, i) => ins.run(table, x.name, x.label, x.type, x.required, x.note, i));
    run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  });
  log('删字段', table + '.' + col, '', 'warn');
}

/* ---------------- 行数据 ---------------- */
function buildWhere(table, kw, filters) {
  const cols = columnsOf(table);
  const where = [], params = [];
  if (kw) {
    const ors = cols.map(c => `${q(c.name)} LIKE ?`);
    if (ors.length) { where.push('(' + ors.join(' OR ') + ')'); cols.forEach(() => params.push('%' + kw + '%')); }
  }
  if (filters && typeof filters === 'object') {
    cols.forEach(c => {
      const v = filters[c.name];
      if (v === undefined || v === null || v === '') return;
      if (c.type === 'INTEGER' || c.type === 'REAL' || c.type === 'NUMERIC') {
        const rng = String(v).match(/^(-?\d+(?:\.\d+)?)\s*~\s*(-?\d+(?:\.\d+)?)$/);
        if (rng) { where.push(`${q(c.name)} BETWEEN ? AND ?`); params.push(+rng[1], +rng[2]); return; }
        where.push(`${q(c.name)} = ?`); params.push(Number(v));
      } else {
        where.push(`${q(c.name)} LIKE ?`); params.push('%' + v + '%');
      }
    });
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

function castVal(v, type) {
  if (v === '' || v === null || v === undefined) return null;
  if (type === 'INTEGER') { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : null; }
  if (type === 'REAL' || type === 'NUMERIC') { const n = Number(v); return Number.isFinite(n) ? n : null; }
  return String(v);
}

const AUDIT = ['id', '_created_at', '_updated_at'];
function selectRows(table, opt) {
  opt = opt || {};
  const cols = columnsOf(table);
  if (!cols.length) throw new Error('表不存在：' + table);
  const size = Math.min(Math.max(parseInt(opt.size, 10) || 20, 1), 1000);
  const page = Math.max(parseInt(opt.page, 10) || 1, 1);
  const w = buildWhere(table, opt.q, opt.filters);
  const sortable = cols.map(c => c.name).concat(AUDIT);
  const sort = sortable.indexOf(opt.sort) >= 0 ? opt.sort : 'id';
  const dir = String(opt.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const total = one(`SELECT COUNT(*) c FROM ${q(table)} ${w.sql}`, ...w.params).c;
  const rows = all(`SELECT * FROM ${q(table)} ${w.sql} ORDER BY ${q(sort)} ${dir} LIMIT ? OFFSET ?`,
    ...w.params, size, (page - 1) * size);
  return { rows, total, page, size, pages: Math.max(Math.ceil(total / size), 1), columns: cols };
}

function allRows(table, opt) {
  opt = opt || {};
  const cols = columnsOf(table);
  const w = buildWhere(table, opt.q, opt.filters);
  const sortable = cols.map(c => c.name).concat(AUDIT);
  const sort = sortable.indexOf(opt.sort) >= 0 ? opt.sort : 'id';
  const dir = String(opt.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return all(`SELECT * FROM ${q(table)} ${w.sql} ORDER BY ${q(sort)} ${dir}`, ...w.params);
}

function insertRow(table, data) {
  const cols = columnsOf(table);
  if (!cols.length) throw new Error('表不存在');
  const names = [], vals = [], ph = [];
  cols.forEach(c => {
    if (!(c.name in data)) {
      if (c.required) throw new Error('必填字段缺失：' + (c.label || c.name));
      return;
    }
    names.push(c.name); vals.push(castVal(data[c.name], c.type)); ph.push('?');
  });
  if (!names.length) throw new Error('没有可写入的数据');
  const info = run(`INSERT INTO ${q(table)}(${names.map(q).join(',')}, _created_at, _updated_at)
                    VALUES(${ph.join(',')}, ?, ?)`, ...vals, now(), now());
  run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  log('新增', table + '#' + info.lastInsertRowid,
    cols.filter(c => c.name in data).map(c => (c.label || c.name) + '=' + data[c.name]).slice(0, 4).join('，'));
  return Number(info.lastInsertRowid);
}

function updateRow(table, id, data) {
  const cols = columnsOf(table);
  const sets = [], vals = [];
  cols.forEach(c => {
    if (!(c.name in data)) return;
    sets.push(`${q(c.name)}=?`); vals.push(castVal(data[c.name], c.type));
  });
  if (!sets.length) throw new Error('没有要修改的字段');
  const info = run(`UPDATE ${q(table)} SET ${sets.join(',')}, _updated_at=? WHERE id=?`, ...vals, now(), id);
  run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  log('修改', table + '#' + id, Object.keys(data).join(','));
  return Number(info.changes);
}

function deleteRows(table, ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number).filter(n => Number.isFinite(n));
  if (!list.length) return 0;
  const stmt = db.prepare(`DELETE FROM ${q(table)} WHERE id=?`);
  tx(() => list.forEach(i => stmt.run(i)));
  run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  log('删除', table, list.length + ' 行', 'warn');
  return list.length;
}

function insertMany(table, arr) {
  const cols = columnsOf(table);
  const stmt = db.prepare(`INSERT INTO ${q(table)}(${cols.map(c => q(c.name)).join(',')}, _created_at, _updated_at)
                           VALUES(${cols.map(() => '?').join(',')}, ?, ?)`);
  const ts = now();
  tx(() => arr.forEach(r => stmt.run(...cols.map(c => castVal(r[c.name], c.type)), ts, ts)));
  run('UPDATE _tables SET updated_at=? WHERE name=?', now(), table);
  log('导入', table, arr.length + ' 行');
  return arr.length;
}

/* ---------------- 统计 / 日志 / 设置 ---------------- */
function overview() {
  const tables = listTables();
  const total = tables.reduce((s, t) => s + t.rows, 0);
  const today = now().slice(0, 10);
  let todayNew = 0;
  tables.forEach(t => {
    todayNew += one(`SELECT COUNT(*) c FROM ${q(t.name)} WHERE date(_created_at)=?`, today).c;
  });
  let size = 0;
  try {
    size = fs.statSync(DB_PATH).size + (fs.existsSync(DB_PATH + '-wal') ? fs.statSync(DB_PATH + '-wal').size : 0);
  } catch (e) { }
  return { tables: tables.length, records: total, today: todayNew, size, recent: logs(12), list: tables };
}
function logs(limit, level) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 2000);
  return level ? all('SELECT * FROM _logs WHERE level=? ORDER BY id DESC LIMIT ?', level, n)
    : all('SELECT * FROM _logs ORDER BY id DESC LIMIT ?', n);
}
function getSetting(k, d) { const r = one('SELECT value FROM _settings WHERE key=?', k); return r ? r.value : d; }
function setSetting(k, v) {
  run('INSERT INTO _settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
}
function checkpoint() { try { exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { } }

module.exports = {
  db, DB_PATH, now, q, log, sqlType, assertName, TYPE_MAP, checkpoint,
  columnsOf, metaOf, listTables, tableExists,
  createTable, dropTable, addColumn, dropColumn,
  selectRows, allRows, insertRow, updateRow, deleteRows, insertMany,
  overview, logs, getSetting, setSetting
};
