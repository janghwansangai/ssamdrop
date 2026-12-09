// 쌤드롭 동시 접속 점검: 연수생 N명(기본 30명)이 동시에 접속한 상태에서
// ① 강사가 보낸 자료가 모두에게 도착하는 시간 ② N명이 같은 파일을 동시에 받는 시간을 잼.
//   npm run test:load            (BASE=https://... N=40 로 바꿀 수 있음)

import { randomBytes, randomInt } from 'node:crypto';
import WebSocket from 'ws';
import { adminPassword } from './password.mjs';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const ORIGIN = new URL(BASE).origin;
const N = Number(process.env.N ?? 30);
const MESSAGES = 10;
const FILE_MB = 5;

const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(BASE).hostname);
const PASSWORD = await adminPassword(BASE);

function cookieJar() {
  const jar = new Map();
  return {
    header: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
    take(res) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        jar.set(pair.slice(0, i), pair.slice(i + 1));
      }
    },
  };
}

async function call(jar, method, path, body, headers = {}) {
  const h = { Origin: ORIGIN, Cookie: jar.header(), ...headers };
  if (body !== undefined && !(body instanceof Buffer)) h['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body instanceof Buffer ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  jar.take(res);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
  return res.json();
}

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const admin = cookieJar();
await call(admin, 'POST', '/api/admin/login', { password: PASSWORD });
const { room } = await call(admin, 'POST', '/api/admin/rooms', { name: `동시 접속 점검 ${N}명` });
console.log(`\n연수방 만듦 (입장코드 ${room.code}), 연수생 ${N}명 접속 중…`);

// 연수생 N명 입장 + 실시간 연결
const t0 = performance.now();
const trainees = await Promise.all(
  Array.from({ length: N }, async (_, i) => {
    const jar = cookieJar();
    // 시험용 가짜 IP는 내 컴퓨터에서만 (Cloudflare는 이 헤더가 붙은 요청을 403으로 거절)
    const ip = IS_LOCAL ? { 'CF-Connecting-IP': `198.51.100.${randomInt(1, 250)}` } : {};
    await call(jar, 'POST', '/api/join', { code: room.code, nickname: `선생님${i + 1}` }, ip);
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/rooms/${room.id}/ws?as=trainee`, {
      headers: { Cookie: jar.header(), Origin: ORIGIN },
    });
    const arrivals = new Map();
    await new Promise((resolve, reject) => {
      ws.on('message', (data) => {
        const ev = JSON.parse(data.toString());
        if (ev.t === 'items' && ev.done) resolve();
        if (ev.t === 'item:add') arrivals.set(ev.item.text ?? ev.item.id, performance.now());
      });
      ws.on('error', reject);
    });
    return { jar, ws, arrivals };
  }),
);
console.log(`  ✓ ${N}명 모두 접속 (${Math.round(performance.now() - t0)}ms)`);

// ① 실시간 전달 시간
const sentAt = new Map();
for (let i = 0; i < MESSAGES; i++) {
  const text = `점검 메시지 ${i + 1}`;
  sentAt.set(text, performance.now());
  await call(admin, 'POST', `/api/rooms/${room.id}/items`, { kind: 'text', text });
  await new Promise((r) => setTimeout(r, 200));
}
await new Promise((r) => setTimeout(r, 1000));

const latencies = [];
let missing = 0;
for (const t of trainees) {
  for (const [text, at] of sentAt) {
    const got = t.arrivals.get(text);
    if (got === undefined) missing++;
    else latencies.push(got - at);
  }
}
latencies.sort((a, b) => a - b);
console.log(
  `  ✓ 자료 ${MESSAGES}개 × ${N}명 = ${latencies.length}건 도착, 누락 ${missing}건` +
    ` · 걸린 시간 중간값 ${Math.round(pct(latencies, 50))}ms, 95% ${Math.round(pct(latencies, 95))}ms, 최대 ${Math.round(latencies.at(-1))}ms`,
);

// ② N명 동시 내려받기
const buf = randomBytes(FILE_MB * 1024 * 1024);
const { file } = await call(admin, 'POST', `/api/rooms/${room.id}/files`, buf, {
  'Content-Type': 'application/pdf',
  'X-File-Name': encodeURIComponent('동시받기 점검.pdf'),
});
await call(admin, 'POST', `/api/rooms/${room.id}/items`, { kind: 'file', fileId: file.id });
const d0 = performance.now();
const sizes = await Promise.all(
  trainees.map(async (t) => {
    const res = await fetch(`${BASE}/f/${room.id}/${file.id}`, { headers: { Cookie: t.jar.header() } });
    return (await res.arrayBuffer()).byteLength;
  }),
);
const dt = (performance.now() - d0) / 1000;
const ok = sizes.filter((s) => s === buf.length).length;
console.log(
  `  ✓ ${FILE_MB}MB 파일 ${N}명 동시 받기: ${ok}/${N}명 성공, ${dt.toFixed(1)}초 (합계 ${((FILE_MB * N) / dt).toFixed(0)}MB/s)`,
);

for (const t of trainees) t.ws.close();
await call(admin, 'DELETE', `/api/admin/rooms/${room.id}`);
console.log('  ✓ 점검용 연수방 정리\n');
if (IS_LOCAL) {
  console.log('※ 로컬(내 컴퓨터) 결과예요. 실제 속도는 배포 후 Cloudflare 서버 기준으로 다시 재요.');
} else {
  console.log('※ 이 컴퓨터 한 대에서 연수생 여러 명을 흉내 낸 결과예요. 받기 속도는 이 컴퓨터 회선을 나눠 쓴 값이에요.');
}
process.exit(missing > 0 || ok < N ? 1 : 0);
