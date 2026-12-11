// 가짜 Cloudflare API (사이드바 '내 연수 서버' 점검용) — 127.0.0.1에서만, 진짜 계정·열쇠 없이
//   node scripts/fake-cloudflare.mjs 8799
//   cd src-tauri && SSAMDROP_CF_API=http://127.0.0.1:8799/client/v4 cargo test -- --ignored push_to_fake_cloudflare
// 개발용 빌드(tauri dev / --debug)도 SSAMDROP_CF_API로 여기에 붙일 수 있음 (배포용 빌드는 무시함)
// 가짜 계정: 주소 이름 faketeacher · ssamdrop(직접 올린 서버, R2 FILES) · classplayer · isee-app(쌤드롭 아님)
// GET /__state = 지금 상태(받은 요청·올린 설정)
import http from 'node:http';
const PORT = Number(process.argv[2] || 8799);
const ACCT = '0123456789abcdef0123456789abcdef';
const DO = (name, cls) => ({ type: 'durable_object_namespace', name, class_name: cls, namespace_id: name.toLowerCase() + '-ns' });
const state = {
  sub: 'faketeacher',
  scripts: {
    ssamdrop: {
      modified_on: '2026-12-08T05:54:32Z',
      migration_tag: 'v1',
      bindings: [DO('REGISTRY', 'Registry'), DO('ROOM', 'Room'), { type: 'r2_bucket', name: 'FILES', bucket_name: 'ssamdrop-files' }, { type: 'secret_text', name: 'ADMIN_PASSWORD' }, { type: 'secret_text', name: 'SESSION_SECRET' }],
    },
    classplayer: { modified_on: '2026-11-02T01:00:00Z', migration_tag: null, bindings: [] },
    'isee-app': { modified_on: '2026-10-02T01:00:00Z', migration_tag: null, bindings: [{ type: 'kv_namespace', name: 'KV', namespace_id: 'kv1' }] },
  },
  meta: {},
  calls: [],
};
const ok = (res, result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, errors: [], messages: [], result })); };
const bad = (res, status, code, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, errors: [{ code, message }], result: null })); };
const metadataOf = (req, body) => {
  const b = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] || '');
  const boundary = '--' + (b[1] || b[2]);
  for (const part of body.toString('latin1').split(boundary)) {
    if (!/name="metadata"/.test(part)) continue;
    const i = part.indexOf('\r\n\r\n');
    return JSON.parse(Buffer.from(part.slice(i + 4).replace(/\r\n$/, ''), 'latin1').toString('utf8'));
  }
  return null;
};
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    state.calls.push(req.method + ' ' + p);
    if (p === '/__state') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(state)); }
    const m = p.match(/^\/client\/v4(\/.*)$/);
    if (!m) return bad(res, 404, 7000, 'no route');
    const path = m[1];
    if (req.method === 'GET' && path === '/accounts') return ok(res, [{ id: ACCT, name: '시험 계정' }]);
    const a = path.match(/^\/accounts\/([0-9a-f]+)\/(.*)$/);
    if (!a || a[1] !== ACCT) return bad(res, 403, 10000, 'Authentication error');
    const rest = a[2];
    if (rest === 'workers/subdomain') {
      if (req.method === 'GET') return state.sub ? ok(res, { subdomain: state.sub }) : bad(res, 404, 10007, 'no subdomain');
      state.sub = JSON.parse(body).subdomain; return ok(res, { subdomain: state.sub });
    }
    if (req.method === 'GET' && rest === 'workers/scripts') {
      return ok(res, Object.entries(state.scripts).map(([id, s]) => ({ id, modified_on: s.modified_on, migration_tag: s.migration_tag })));
    }
    let r;
    if ((r = rest.match(/^workers\/services\/([^/]+)$/))) {
      const s = state.scripts[r[1]];
      return s ? ok(res, { id: r[1], default_environment: { script: { migration_tag: s.migration_tag } } }) : bad(res, 404, 10090, 'service not found');
    }
    if ((r = rest.match(/^workers\/scripts\/([^/]+)\/settings$/))) {
      const s = state.scripts[r[1]];
      return s ? ok(res, { bindings: s.bindings }) : bad(res, 404, 10007, 'script not found');
    }
    if ((r = rest.match(/^workers\/scripts\/([^/]+)\/assets-upload-session$/))) return ok(res, { jwt: 'fake.eyJ9.jwt', buckets: [] });
    if ((r = rest.match(/^workers\/scripts\/([^/]+)\/secrets$/)) && req.method === 'PUT') {
      const s = state.scripts[r[1]]; const { name } = JSON.parse(body);
      s.bindings = s.bindings.filter((x) => !(x.type === 'secret_text' && x.name === name)).concat({ type: 'secret_text', name });
      return ok(res, { name, type: 'secret_text' });
    }
    if ((r = rest.match(/^workers\/scripts\/([^/]+)\/subdomain$/)) && req.method === 'POST') return ok(res, { enabled: true });
    if ((r = rest.match(/^workers\/scripts\/([^/]+)$/)) && req.method === 'PUT') {
      const name = r[1]; const meta = metadataOf(req, body); const old = state.scripts[name];
      state.meta[name] = meta;
      const mig = meta.migrations;
      if (old && mig?.old_tag && mig.old_tag !== old.migration_tag) return bad(res, 400, 10079, 'migration tag mismatch');
      const keep = old && (meta.keep_bindings || []).length ? old.bindings.filter((x) => meta.keep_bindings.includes(x.type)) : [];
      const sent = meta.bindings.map((x) => (x.type === 'secret_text' ? { type: 'secret_text', name: x.name } : x));
      state.scripts[name] = { modified_on: new Date().toISOString(), migration_tag: mig?.new_tag ?? old?.migration_tag ?? null, bindings: [...sent, ...keep.filter((k) => !sent.some((s) => s.name === k.name))] };
      return ok(res, { id: name });
    }
    return bad(res, 404, 7003, 'no route ' + req.method + ' ' + rest);
  });
}).listen(PORT, '127.0.0.1', () => console.log('fake cloudflare on', PORT));
