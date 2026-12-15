// Switch 接口地圖 — small Node server: serves the page and keeps the whole map in SQLite.
// No npm packages: uses node:http and node:sqlite (Node 22.13+).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const KEEP = +process.env.HISTORY_KEEP || 500; // how many old versions to keep
const MAX_BODY = 20 * 1024 * 1024;
const PUB = path.join(__dirname, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'switch-port-map.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL, json TEXT, updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS history (version INTEGER PRIMARY KEY, json TEXT NOT NULL, saved_at TEXT NOT NULL, saved_by TEXT);
INSERT OR IGNORE INTO state (id, version, json) VALUES (1, 0, NULL);`);

const getState = db.prepare('SELECT version, json, updated_at, updated_by FROM state WHERE id=1');
const setState = db.prepare('UPDATE state SET version=?, json=?, updated_at=?, updated_by=? WHERE id=1 AND version=?');
const addHist = db.prepare('INSERT OR REPLACE INTO history (version, json, saved_at, saved_by) VALUES (?,?,?,?)');
const trimHist = db.prepare('DELETE FROM history WHERE version <= ?');
const listHist = db.prepare('SELECT version, saved_at, saved_by, length(json) AS bytes FROM history ORDER BY version DESC LIMIT 100');
const oneHist = db.prepare('SELECT json FROM history WHERE version=?');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function who(req) { return req.headers['cf-access-authenticated-user-email'] || req.socket.remoteAddress || ''; }
function readBody(req) {
  return new Promise((ok, bad) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > MAX_BODY) { bad(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
    req.on('error', bad);
  });
}
function current() {
  const r = getState.get();
  return { version: r.version, S: r.json ? JSON.parse(r.json) : null, updated_at: r.updated_at, updated_by: r.updated_by };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (p === '/api/version' && req.method === 'GET') return send(res, 200, { version: getState.get().version });
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, current());
    if (p === '/api/state' && req.method === 'PUT') {
      const body = JSON.parse(await readBody(req));
      if (!body || typeof body.S !== 'object' || body.S === null || !Array.isArray(body.S.areas) || !Array.isArray(body.S.racks) || !Array.isArray(body.S.devs) || typeof body.S.P !== 'object')
        return send(res, 400, { error: '資料格式不對' });
      const cur = getState.get();
      if (body.version !== cur.version) return send(res, 409, current());
      const json = JSON.stringify(body.S), now = new Date().toISOString(), by = who(req), next = cur.version + 1;
      db.exec('BEGIN');
      try {
        const r = setState.run(next, json, now, by, cur.version);
        if (r.changes !== 1) { db.exec('ROLLBACK'); return send(res, 409, current()); }
        addHist.run(next, json, now, by);
        trimHist.run(next - KEEP);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return send(res, 200, { version: next });
    }
    if (p === '/api/backup' && req.method === 'GET') {
      const c = current(), stamp = (c.updated_at || new Date().toISOString()).replace(/[:.]/g, '-');
      return send(res, 200, JSON.stringify(c, null, 1), 'application/json; charset=utf-8', { 'Content-Disposition': `attachment; filename="switch-port-map-v${c.version}-${stamp}.json"` });
    }
    if (p === '/api/history' && req.method === 'GET') return send(res, 200, listHist.all());
    const hm = p.match(/^\/api\/history\/(\d+)$/);
    if (hm && req.method === 'GET') { const r = oneHist.get(+hm[1]); return r ? send(res, 200, r.json) : send(res, 404, { error: '找不到這個版本' }); }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    const file = path.normalize(path.join(PUB, p === '/' ? 'index.html' : decodeURIComponent(p)));
    if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
    });
  } catch (e) {
    send(res, e.code === 413 ? 413 : e instanceof SyntaxError ? 400 : 500, { error: e.code === 413 ? '資料太大' : e instanceof SyntaxError ? 'JSON 格式不對' : '伺服器錯誤' });
    if (!(e instanceof SyntaxError) && e.code !== 413) console.error(e);
  }
});
server.listen(PORT, () => console.log(`switch-port-map listening on :${PORT}, data in ${DATA_DIR}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); try { db.close(); } catch {} process.exit(0); });
