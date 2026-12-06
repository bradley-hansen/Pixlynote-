'use strict';
// Local (non-production) HTTP wrapper around the patched misty-frog Worker, for
// POST /support/feedback tests. EMAIL_MODE=test so Resend is never called.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..', '..');
const DEFAULT_BASES = [
  process.env.SUPPORT_FEEDBACK_BASE,
  path.resolve(REPO, '..', 'support-feedback-notes', 'live-worker-a738c13a.js'),
].filter(Boolean);

function liveBase() {
  return DEFAULT_BASES.find((p) => fs.existsSync(p)) || '';
}

function freshGuard() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(q, ...args) {
      const st = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []);
      return { toArray: () => rows };
    }
  };
  return new this.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
}

async function loadPatchedWorker(base) {
  if (!base) throw new Error('no live Worker base (set SUPPORT_FEEDBACK_BASE)');
  const out = path.join(os.tmpdir(), 'worker-support-feedback-' + process.pid + '-' + Date.now() + '.mjs');
  execFileSync('python3', [path.join(REPO, 'tools', 'support-feedback', 'patch_worker.py'), base, out]);
  fs.writeFileSync(
    out,
    fs.readFileSync(out, 'utf8').replace(
      /import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/,
      'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'
    )
  );
  const mod = await import('file://' + out);
  return { mod, out };
}

function makeEnv(mod, extras) {
  const emails = [];
  const outbound = [];
  const env = Object.assign({
    EMAIL_MODE: 'test',
    ALLOW_LOCAL_ORIGINS: 'on',
    EXTRA_ORIGINS: '',
    RESEND_API_KEY: '',
    __captureEmail: (p) => emails.push(JSON.parse(JSON.stringify(p))),
    __outbound: outbound,
  }, extras || {});
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(q, ...args) {
      const st = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []);
      return { toArray: () => rows };
    }
  };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
  return { env, emails, outbound, resetGuard() {
    const g2 = new mod.Guard({ storage: { sql: {
      exec(q, ...args) {
        const st = db.prepare(q);
        // new in-memory db
        return { toArray: () => [] };
      }
    }, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
    // replace with a brand-new db
  } };
}

function resetEnvGuard(mod, env) {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(q, ...args) {
      const st = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []);
      return { toArray: () => rows };
    }
  };
  const g = new mod.Guard({ storage: { sql, getAlarm: async () => 1, setAlarm: async () => {} } }, {});
  env.GUARD = { idFromName: () => 'global', get: () => g };
}

async function callWorker(mod, env, p, opts) {
  opts = opts || {};
  const method = opts.method || 'POST';
  const headers = Object.assign({
    Origin: opts.origin || 'https://pixlynote.com',
    'Content-Type': 'application/json',
    'CF-Connecting-IP': opts.ip || '203.0.113.9',
  }, opts.headers || {});
  const init = { method, headers };
  if (method !== 'GET' && method !== 'OPTIONS' && opts.body !== undefined) {
    init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  if (opts.contentType === null) delete headers['Content-Type'];
  const res = await mod.default.fetch(new Request('https://worker.test' + p, init), env);
  let j = null;
  try { j = await res.json(); } catch (e) {}
  return { status: res.status, body: j, headers: res.headers };
}

async function startLocalWorkerServer(mod, env, emails) {
  let fail = false;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === '/__emails' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify(emails));
        return;
      }
      if (req.url === '/__reset' && req.method === 'POST') {
        emails.length = 0;
        fail = false;
        resetEnvGuard(mod, env);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/__fail' && req.method === 'POST') {
        fail = true;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (fail && req.url && req.url.replace(/\/+$/, '') === '/support/feedback' && req.method === 'POST') {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' });
        res.end(JSON.stringify({ ok: false, error: 'send_failed' }));
        return;
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const buf = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v == null) continue;
        if (k === 'transfer-encoding' || k === 'connection') continue;
        try { headers.set(k, Array.isArray(v) ? v.join(', ') : String(v)); } catch (e) {}
      }
      const url = 'https://worker.test' + req.url;
      const init = { method: req.method, headers };
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') init.body = buf;
      const wres = await mod.default.fetch(new Request(url, init), env);
      const body = Buffer.from(await wres.arrayBuffer());
      const out = {};
      wres.headers.forEach((val, key) => { out[key] = val; });
      res.writeHead(wres.status, out);
      res.end(body);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'local_worker_error' }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = 'http://127.0.0.1:' + addr.port;
  return {
    url,
    emails,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { liveBase, loadPatchedWorker, makeEnv, resetEnvGuard, callWorker, startLocalWorkerServer };
