// 쌤드롭 기능·보안 자동 점검
//   npm run test:smoke                  → 기능·보안 점검
//   npm run test:smoke -- --rate-limit  → 무작위 대입 차단(rate limit)까지 점검 (10분간 시험용 IP가 막힘, 내 컴퓨터에서만)
// 기본 주소: http://localhost:5173 (다른 주소는 BASE=https://... 로 지정 → 강사 비밀번호를 물어봄)

import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';
import { adminPassword } from './password.mjs';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const ORIGIN = new URL(BASE).origin;
const WITH_RATE_LIMIT = process.argv.includes('--rate-limit');
const PART = 20 * 1024 * 1024;

const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(BASE).hostname);
if (WITH_RATE_LIMIT && !IS_LOCAL) {
  // 인터넷에서는 시험용 IP를 쓸 수 없어 강사님 진짜 IP(=연수장 와이파이)가 10분간 막힘
  console.error('차단 점검(--rate-limit)은 내 컴퓨터(localhost)에서만 해요.');
  process.exit(1);
}
const PASSWORD = await adminPassword(BASE);

// ───────── 작은 도구들 ─────────

let passed = 0;
let failed = 0;
const notes = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      → ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function eq(actual, expected, label) {
  assert(actual === expected, `${label}: 기대 ${JSON.stringify(expected)}, 실제 ${JSON.stringify(actual)}`);
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  cookies = new Map();
  constructor(ip) {
    this.ip = ip;
  }
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async req(method, path, { json, body, headers = {}, origin = ORIGIN } = {}) {
    const h = { ...headers };
    if (this.cookies.size) h.Cookie = this.cookieHeader();
    if (origin && method !== 'GET' && method !== 'HEAD') h.Origin = origin;
    // 시험용 가짜 IP는 내 컴퓨터에서만 (Cloudflare는 이 헤더가 붙은 요청을 403으로 거절)
    if (this.ip && IS_LOCAL) h['CF-Connecting-IP'] = this.ip;
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    const res = await fetch(BASE + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
    return res;
  }
  async json(method, path, opts) {
    const res = await this.req(method, path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data, res };
  }
  ws(roomId, as) {
    return openWs(`${BASE.replace(/^http/, 'ws')}/api/rooms/${roomId}/ws?as=${as}`, {
      Cookie: this.cookieHeader(),
      Origin: ORIGIN,
    });
  }
}

function openWs(url, headers) {
  const ws = new WebSocket(url, { headers });
  const msgs = [];
  const waiters = new Set();
  ws.on('message', (data) => {
    const text = data.toString();
    let ev;
    try {
      ev = JSON.parse(text);
    } catch {
      ev = text;
    }
    msgs.push({ ev, at: performance.now() });
    for (const w of [...waiters]) w();
  });
  const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
  const opened = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  return {
    ws,
    msgs,
    opened,
    closed,
    waitFor(pred, timeout = 5000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const m = msgs.find((x) => pred(x.ev));
          if (!m) return false;
          waiters.delete(check);
          clearTimeout(timer);
          resolve(m);
          return true;
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error('기다리던 실시간 소식이 오지 않음'));
        }, timeout);
        if (!check()) waiters.add(check);
      });
    },
    /** hello + 자료 목록(items … done) 모두 받을 때까지 */
    async snapshot() {
      await this.waitFor((e) => e.t === 'items' && e.done);
      await this.waitFor((e) => e.t === 'subs' && e.done);
      const items = msgs.filter((m) => m.ev.t === 'items').flatMap((m) => m.ev.items);
      const subs = msgs.filter((m) => m.ev.t === 'subs').flatMap((m) => m.ev.subs);
      return {
        hello: msgs.find((m) => m.ev.t === 'hello')?.ev,
        items,
        subs,
        chunks: msgs.filter((m) => m.ev.t === 'items').length,
      };
    },
    close() {
      ws.close();
    },
  };
}

async function uploadSimple(client, roomId, buf, name, type, { base = `/api/rooms/${roomId}` } = {}) {
  const r = await client.json('POST', `${base}/files`, {
    body: buf,
    headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name) },
  });
  assert(r.status === 200, `작은 파일 올리기 실패 ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.file;
}

async function uploadMultipart(client, roomId, buf, name, type, { declaredSize, base = `/api/rooms/${roomId}` } = {}) {
  const start = await client.json('POST', `${base}/uploads`, {
    json: { name, size: declaredSize ?? buf.length, type },
  });
  if (start.status !== 200) return start;
  const { fileId, uploadId, partSize } = start.data;
  const count = Math.ceil(buf.length / partSize);
  const parts = await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const chunk = buf.subarray(i * partSize, Math.min(buf.length, (i + 1) * partSize));
      const r = await client.json(
        'PUT',
        `${base}/uploads/${fileId}/parts/${i + 1}?uploadId=${encodeURIComponent(uploadId)}`,
        { body: chunk, headers: { 'Content-Type': 'application/octet-stream' } },
      );
      assert(r.status === 200, `조각 ${i + 1} 실패 ${r.status}`);
      return r.data;
    }),
  );
  return client.json('POST', `${base}/uploads/${fileId}/complete`, { json: { uploadId, parts } });
}

async function download(client, path, headers = {}) {
  const res = await client.req('GET', path, { headers });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

function fakeIp() {
  return `198.51.100.${randomInt(1, 250)}`;
}

// ───────── 점검 시작 ─────────

console.log(`\n쌤드롭 점검: ${BASE}\n`);

const admin = new Client();
const trainee = new Client(fakeIp());
const outsider = new Client();
let roomA;
let roomB;
let adminWs;
let traineeWs;

console.log('[관리자 로그인·연수방]');

await test('로그인 없이 관리자 기능 → 401', async () => {
  const r = await outsider.json('GET', '/api/admin/rooms');
  eq(r.status, 401, '상태');
});

await test('틀린 비밀번호 → 401 (일반 안내 문구)', async () => {
  const r = await new Client(fakeIp()).json('POST', '/api/admin/login', { json: { password: 'wrong-password' } });
  eq(r.status, 401, '상태');
  eq(r.data.message, '비밀번호가 맞지 않아요.', '문구');
});

await test('다른 사이트에서 보낸 로그인 요청 → 403 (CSRF 차단)', async () => {
  const r = await new Client(fakeIp()).json('POST', '/api/admin/login', {
    json: { password: PASSWORD },
    origin: 'https://evil.example',
  });
  eq(r.status, 403, '상태');
});

await test('올바른 비밀번호 → 로그인 쿠키(HttpOnly, SameSite=Lax)', async () => {
  const r = await admin.json('POST', '/api/admin/login', { json: { password: PASSWORD } });
  eq(r.status, 200, '상태');
  const cookie = r.res.headers.getSetCookie().join(' | ');
  assert(/HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), `쿠키 속성 확인: ${cookie.replace(/=[^;]+;/, '=…;')}`);
});

await test('서버 확인(/api/hello): 로그인 없이 쌤드롭·버전만 알려 줌', async () => {
  const r = await outsider.json('GET', '/api/hello');
  eq(r.status, 200, '상태');
  eq(r.data?.app, 'ssamdrop', 'app');
  assert(/^\d+\.\d+\.\d+$/.test(r.data?.version ?? ''), `버전 모양: ${r.data?.version}`);
  eq(Object.keys(r.data).filter((k) => !['app', 'version', 'shortUrl'].includes(k)).length, 0, '다른 값 없음');
});

await test('서버 설정(짧은 주소): 강사만, https만, 지우기', async () => {
  eq((await outsider.json('GET', '/api/admin/settings')).status, 401, '로그인 없이 보기');
  eq((await trainee.json('PUT', '/api/admin/settings', { json: { shortUrl: 'bit.ly/x' } })).status, 401, '연수생이 바꾸기');
  const before = await admin.json('GET', '/api/admin/settings');
  eq(before.status, 200, '강사 보기');
  const set = await admin.json('PUT', '/api/admin/settings', { json: { shortUrl: 'bit.ly/우리연수' } });
  eq(set.status, 200, '저장');
  eq(set.data?.shortUrl, 'https://bit.ly/%EC%9A%B0%EB%A6%AC%EC%97%B0%EC%88%98', 'https를 붙여 저장');
  eq((await outsider.json('GET', '/api/hello')).data?.shortUrl, set.data.shortUrl, '입장 화면에 보임');
  for (const bad of ['javascript:alert(1)', 'http://bit.ly/x', 'ftp://bit.ly/x', 'x'.repeat(400)]) {
    eq((await admin.json('PUT', '/api/admin/settings', { json: { shortUrl: bad } })).status, 400, `이상한 주소 ${bad.slice(0, 20)}`);
  }
  const cleared = await admin.json('PUT', '/api/admin/settings', { json: { shortUrl: before.data?.shortUrl ?? '' } });
  eq(cleared.status, 200, '되돌리기');
});

await test('연수방 만들기 (입장코드 자동)', async () => {
  const r = await admin.json('POST', '/api/admin/rooms', { json: { name: '점검용 연수방 A' } });
  eq(r.status, 201, '상태');
  assert(/^\d{4}$/.test(r.data.room.code), '입장코드 4자리');
  roomA = r.data.room;
});

await test('연수방 만들기 (입장코드 직접) + 같은 코드 중복 → 409', async () => {
  let code;
  do code = String(randomInt(1000, 10000));
  while (code === roomA.code);
  const r = await admin.json('POST', '/api/admin/rooms', { json: { name: '점검용 연수방 B', code } });
  eq(r.status, 201, '상태');
  eq(r.data.room.code, code, '코드');
  roomB = r.data.room;
  const dup = await admin.json('POST', '/api/admin/rooms', { json: { name: '중복', code } });
  eq(dup.status, 409, '중복 상태');
});

await test('입력값 검사: 이름 없음 / 이상한 코드 → 400', async () => {
  eq((await admin.json('POST', '/api/admin/rooms', { json: { name: '   ' } })).status, 400, '빈 이름');
  eq((await admin.json('POST', '/api/admin/rooms', { json: { name: 'x', code: '12a4' } })).status, 400, '코드');
  eq((await admin.json('POST', '/api/admin/rooms', { body: 'name=x', headers: { 'Content-Type': 'text/plain' } })).status, 415, 'JSON 아님');
});

console.log('\n[연수생 입장]');

async function unusedCode() {
  const used = new Set((await admin.json('GET', '/api/admin/rooms')).data.rooms.map((r) => r.code));
  let code;
  do code = String(randomInt(1000, 10000));
  while (used.has(code));
  return code;
}

await test('틀린 입장코드 → 404 "입장코드를 다시 확인해 주세요."', async () => {
  const r = await new Client(fakeIp()).json('POST', '/api/join', { json: { code: await unusedCode(), nickname: '테스트' } });
  eq(r.status, 404, '상태');
  eq(r.data.message, '입장코드를 다시 확인해 주세요.', '문구');
});

await test('닉네임 없이 입장 → 400', async () => {
  const r = await new Client(fakeIp()).json('POST', '/api/join', { json: { code: roomA.code, nickname: '' } });
  eq(r.status, 400, '상태');
});

await test('올바른 코드 + 닉네임 → 입장, /api/me 로 확인', async () => {
  const r = await trainee.json('POST', '/api/join', {
    json: { code: roomA.code, nickname: '  김선생 \u0007 ', clientId: 'abcdefgh12345678' },
  });
  eq(r.status, 200, '상태');
  eq(r.data.me.nickname, '김선생', '닉네임 정리(제어문자 제거)');
  const me = await trainee.json('GET', '/api/me');
  eq(me.status, 200, 'me 상태');
  eq(me.data.room.name, '점검용 연수방 A', '방 이름');
});

await test('연수생은 관리자 기능 못 씀 → 401', async () => {
  eq((await trainee.json('GET', '/api/admin/rooms')).status, 401, '목록');
  eq((await trainee.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'text', text: 'x' } })).status, 401, '자료 올리기');
});

await test('위조한 입장 쿠키 → 거부', async () => {
  const forged = new Client();
  const [body, sig] = trainee.cookies.get('sd_t').split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  payload.r = roomB.id;
  forged.cookies.set('sd_t', `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`);
  eq((await forged.json('GET', '/api/me')).status, 401, '상태');
});

console.log('\n[실시간 전달]');

await test('연수생·강사 실시간 연결 + 접속자 표시', async () => {
  traineeWs = trainee.ws(roomA.id, 'trainee');
  const snap = await traineeWs.snapshot();
  eq(snap.hello.role, 'trainee', '역할');
  eq(snap.hello.members, undefined, '연수생에게는 접속자 명단 안 보냄');
  adminWs = admin.ws(roomA.id, 'admin');
  const adminSnap = await adminWs.snapshot();
  eq(adminSnap.hello.role, 'admin', '강사 역할');
  assert(adminSnap.hello.members.some((m) => m.nickname === '김선생'), '강사에게 접속자 명단');
});

await test('같은 브라우저의 탭 2개 → 접속자 1명으로 셈', async () => {
  const tab2 = trainee.ws(roomA.id, 'trainee');
  await tab2.snapshot();
  await sleep(150);
  const last = [...adminWs.msgs].reverse().find((m) => m.ev.t === 'presence');
  eq(last.ev.online, 1, '접속자 수');
  tab2.close();
});

let firstItem;
await test('접속 인원 확인(/api/live): 서버 열쇠가 있어야만, 인원만 알려 줌', async () => {
  const key = IS_LOCAL ? (readFileSync('.dev.vars', 'utf8').match(/^UPDATE_KEY=(.*)$/m)?.[1]?.trim() ?? '') : '';
  const none = await outsider.json('GET', '/api/live');
  if (!key) {
    eq(none.status, 404, '열쇠가 없는 서버');
    return;
  }
  eq(none.status, 401, '열쇠 없이');
  eq((await outsider.json('GET', '/api/live', { headers: { 'X-Ssamdrop-Key': `${key.slice(0, -1)}x` } })).status, 401, '틀린 열쇠');
  eq((await admin.json('GET', '/api/live')).status, 401, '강사 로그인만으로는 안 됨');
  const r = await outsider.json('GET', '/api/live', { headers: { 'X-Ssamdrop-Key': key } });
  eq(r.status, 200, '맞는 열쇠');
  assert(r.data.people >= 1 && r.data.rooms >= 1, `접속 인원: ${JSON.stringify(r.data)}`);
  eq(Object.keys(r.data).sort().join(','), 'people,rooms', '인원만');
});

await test('강사가 보낸 글 → 연수생 화면에 즉시 도착', async () => {
  const t0 = performance.now();
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, {
    json: { kind: 'text', text: '<script>alert(1)</script>\n안녕하세요 https://example.com' },
  });
  eq(r.status, 201, '상태');
  firstItem = r.data.item;
  const got = await traineeWs.waitFor((e) => e.t === 'item:add' && e.item.id === firstItem.id);
  notes.push(`실시간 전달 시간(${IS_LOCAL ? '로컬' : '인터넷'}): ${Math.round(got.at - t0)}ms (요청 시작 → 연수생 도착)`);
  eq(got.ev.item.text, '<script>alert(1)</script>\n안녕하세요 https://example.com', '글자 그대로 보관(화면이 글자로만 표시)');
});

await test('위험한 링크(javascript:) → 400', async () => {
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'link', url: 'javascript:alert(1)' } });
  eq(r.status, 400, '상태');
});

await test('링크·구분선 보내기', async () => {
  const link = await admin.json('POST', `/api/rooms/${roomA.id}/items`, {
    json: { kind: 'link', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  });
  eq(link.status, 201, '링크');
  const div = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'divider', title: '2교시 실습' } });
  eq(div.status, 201, '구분선');
  await traineeWs.waitFor((e) => e.t === 'item:add' && e.item.kind === 'divider');
});

await test('보낼 준비(숨김) → 연수생에게 안 감, 보내기 → 그때 도착', async () => {
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'text', text: '미리 준비한 자료', hidden: true } });
  eq(r.status, 201, '상태');
  const id = r.data.item.id;
  await adminWs.waitFor((e) => e.t === 'item:add' && e.item.id === id);
  await sleep(300);
  assert(!traineeWs.msgs.some((m) => m.ev.item?.id === id), '숨긴 자료가 연수생에게 감');
  const reveal = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${id}`, { json: { hidden: false } });
  eq(reveal.status, 200, '보내기 상태');
  const got = await traineeWs.waitFor((e) => e.t === 'item:add' && e.item.id === id);
  assert(got.ev.item.pos > firstItem.pos, '보낸 순간 맨 아래로');
});

await test('고정 → 연수생 화면에 반영', async () => {
  const r = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: { pinned: true } });
  eq(r.status, 200, '상태');
  await traineeWs.waitFor((e) => e.t === 'item:update' && e.item.id === firstItem.id && e.item.pinned === true);
});

console.log('\n[파일 올리기·내려받기]');

const small = randomBytes(1024 * 1024 + 123);
let smallItem;
await test('작은 파일(1MB) 올리기 → 연수생이 받은 내용이 원본과 같음', async () => {
  const file = await uploadSimple(admin, roomA.id, small, '연수 자료 1차시.hwp', '');
  eq(file.type, 'application/octet-stream', '형식 모름 → 내려받기 전용');
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'file', fileId: file.id } });
  eq(r.status, 201, '자료 만들기');
  smallItem = r.data.item;
  await traineeWs.waitFor((e) => e.t === 'item:add' && e.item.id === smallItem.id);
  const { res, buf } = await download(trainee, `/f/${roomA.id}/${file.id}/x`);
  eq(res.status, 200, '내려받기 상태');
  eq(sha(buf), sha(small), '내용 일치');
  const cd = res.headers.get('content-disposition');
  assert(cd.startsWith('attachment') && cd.includes("filename*=UTF-8''%EC%97%B0%EC%88%98"), `한글 파일 이름: ${cd}`);
  eq(res.headers.get('x-content-type-options'), 'nosniff', 'nosniff');
});

await test('같은 파일로 자료를 두 번 만들 수 없음', async () => {
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'file', fileId: smallItem.file.id } });
  eq(r.status, 400, '상태');
});

await test('이어받기·영상 넘기기용 Range 요청 → 206 + 정확한 부분', async () => {
  const { res, buf } = await download(trainee, `/f/${roomA.id}/${smallItem.file.id}`, { Range: 'bytes=1000-1999' });
  eq(res.status, 206, '상태');
  eq(res.headers.get('content-range'), `bytes 1000-1999/${small.length}`, 'Content-Range');
  eq(sha(buf), sha(small.subarray(1000, 2000)), '부분 내용');
  const tail = await download(trainee, `/f/${roomA.id}/${smallItem.file.id}`, { Range: 'bytes=-100' });
  eq(sha(tail.buf), sha(small.subarray(small.length - 100)), '끝부분');
  const etag = res.headers.get('etag');
  const cached = await trainee.req('GET', `/f/${roomA.id}/${smallItem.file.id}`, { headers: { 'If-None-Match': etag } });
  eq(cached.status, 304, '이미 받은 파일 → 304');
});

await test('HTML 파일은 절대 화면에 열리지 않고 내려받기만 (XSS 방지)', async () => {
  const file = await uploadSimple(admin, roomA.id, Buffer.from('<script>alert(1)</script>'), 'evil.html', 'text/html');
  const { res } = await download(trainee, `/f/${roomA.id}/${file.id}`);
  assert(res.headers.get('content-disposition').startsWith('attachment'), 'attachment');
  assert(/sandbox/.test(res.headers.get('content-security-policy') ?? ''), 'CSP sandbox');
});

await test('이미지 + 미리보기 → 사진 자료, 화면에서 바로 보기(inline)', async () => {
  // 1x1 PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
  const file = await uploadSimple(admin, roomA.id, png, '화면 캡처.png', 'image/png');
  const prev = await uploadSimple(admin, roomA.id, png, '미리보기.png', 'image/png');
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, {
    json: { kind: 'image', fileId: file.id, previewId: prev.id, width: 1, height: 1 },
  });
  eq(r.status, 201, '상태');
  eq(r.data.item.preview.id, prev.id, '미리보기 연결');
  const { res } = await download(trainee, `/f/${roomA.id}/${file.id}`);
  assert(res.headers.get('content-disposition').startsWith('inline'), 'inline');
  eq(res.headers.get('content-type'), 'image/png', '형식');
  const dl = await download(trainee, `/f/${roomA.id}/${file.id}?dl=1`);
  assert(dl.res.headers.get('content-disposition').startsWith('attachment'), '?dl=1 → 저장');
});

const big = randomBytes(45 * 1024 * 1024);
await test('큰 파일(45MB, 3조각 동시) 올리기 → 받은 내용이 원본과 같음', async () => {
  const t0 = performance.now();
  const r = await uploadMultipart(admin, roomA.id, big, '실습 영상 원본.mp4', 'video/mp4');
  eq(r.status, 200, `완료 상태 ${JSON.stringify(r.data)}`);
  const up = performance.now() - t0;
  const item = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'video', fileId: r.data.file.id } });
  eq(item.status, 201, '자료 만들기');
  const t1 = performance.now();
  const { res, buf } = await download(trainee, `/f/${roomA.id}/${r.data.file.id}`);
  const down = performance.now() - t1;
  eq(res.status, 200, '내려받기');
  eq(buf.length, big.length, '크기');
  eq(sha(buf), sha(big), '내용 일치');
  notes.push(`45MB 올리기 ${(up / 1000).toFixed(1)}초, 내려받기 ${(down / 1000).toFixed(1)}초 (${IS_LOCAL ? '로컬 디스크 기준' : '이 컴퓨터 회선 기준'})`);
});

await test('선언한 크기와 실제 크기가 다르면 거절 (용량 장부 보호)', async () => {
  const buf = randomBytes(PART + 6 * 1024 * 1024);
  const r = await uploadMultipart(admin, roomA.id, buf, 'mismatch.bin', 'application/octet-stream', {
    declaredSize: PART + 5 * 1024 * 1024,
  });
  eq(r.status, 400, '상태');
  eq(r.data.error, 'size_mismatch', '오류 종류');
});

await test('저장 상한을 넘는 파일 → 413(파일 하나 한도) / 507 "저장 공간이 부족해요"', async () => {
  const { cap, used } = (await admin.json('GET', '/api/admin/rooms')).data.usage;
  const huge = await admin.json('POST', `/api/rooms/${roomA.id}/uploads`, {
    json: { name: 'huge.zip', size: cap + 1, type: 'application/zip' },
  });
  assert([413, 507].includes(huge.status), `전체 상한보다 큰 파일: 기대 413/507, 실제 ${huge.status}`);
  // 올리기 예약만 여러 개 잡아 전체 상한을 넘겨 봄 (내용은 보내지 않고 바로 취소)
  const each = 800 * 1024 ** 2;
  const started = [];
  let full = null;
  for (let i = 0; i <= Math.ceil((cap - used) / each) + 1 && !full; i++) {
    const r = await admin.json('POST', `/api/rooms/${roomA.id}/uploads`, {
      json: { name: `big-${i}.mp4`, size: each, type: 'video/mp4' },
    });
    if (r.status === 200) started.push(r.data);
    else full = r;
  }
  for (const u of started) {
    await admin.req('DELETE', `/api/rooms/${roomA.id}/uploads/${u.fileId}?uploadId=${encodeURIComponent(u.uploadId)}`);
  }
  eq(full?.status, 507, '상한을 넘는 예약');
  assert(/저장 공간이 부족해요/.test(full?.data?.message ?? ''), `안내 문구: ${full?.data?.message}`);
  eq((await admin.json('GET', '/api/admin/rooms')).data.usage.used, used, '취소하면 용량이 돌아옴');
});

console.log('\n[접근 권한]');

await test('입장 안 한 사람 → 파일 403', async () => {
  const { res } = await download(outsider, `/f/${roomA.id}/${smallItem.file.id}`);
  eq(res.status, 403, '상태');
});

await test('다른 연수방 연수생 → 파일 403, 실시간 연결 거부(4401)', async () => {
  const other = new Client(fakeIp());
  eq((await other.json('POST', '/api/join', { json: { code: roomB.code, nickname: '옆방' } })).status, 200, 'B방 입장');
  const { res } = await download(other, `/f/${roomA.id}/${smallItem.file.id}`);
  eq(res.status, 403, '파일');
  const sock = other.ws(roomA.id, 'trainee');
  eq(await sock.closed, 4401, '연결 닫힘 코드');
});

await test('관리자 아닌 사람의 실시간 강사 연결 → 거부(4401)', async () => {
  const sock = trainee.ws(roomA.id, 'admin');
  eq(await sock.closed, 4401, '연결 닫힘 코드');
});

console.log('\n[연수생 → 강사 보내기 (제출)]');

const subPath = `/api/rooms/${roomA.id}/subs`;
const trainee2 = new Client(fakeIp());
let t2Ws;
let traineeId;
let trainee2Id;
let subText;
let subLink;
let subFile;
const subBuf = randomBytes(300 * 1024 + 7);

await test('다른 연수생(이선생) 입장 + 실시간 연결', async () => {
  const r = await trainee2.json('POST', '/api/join', { json: { code: roomA.code, nickname: '이선생' } });
  eq(r.status, 200, '입장');
  trainee2Id = r.data.me.clientId;
  traineeId = (await trainee.json('GET', '/api/me')).data.me.clientId;
  t2Ws = trainee2.ws(roomA.id, 'trainee');
  const snap = await t2Ws.snapshot();
  eq(snap.subs.length, 0, '처음엔 보낸 것 없음');
});

await test('글 보내기 → 강사와 보낸 본인에게만 실시간 도착 (다른 연수생은 못 봄)', async () => {
  const r = await trainee.json('POST', subPath, { json: { kind: 'text', text: '질문 있어요: 2번 실습이 안 돼요 <b>x</b>' } });
  eq(r.status, 201, '상태');
  subText = r.data.sub;
  eq(subText.nickname, '김선생', '보낸 사람');
  eq(subText.read, false, '아직 확인 안 함');
  await adminWs.waitFor((e) => e.t === 'sub:add' && e.sub.id === subText.id);
  await traineeWs.waitFor((e) => e.t === 'sub:add' && e.sub.id === subText.id);
  await sleep(300);
  assert(!t2Ws.msgs.some((m) => m.ev.sub?.id === subText.id), '다른 연수생에게 제출이 보임');
});

await test('링크 보내기 / 위험한 링크·구분선·빈 글 → 400', async () => {
  const ok = await trainee.json('POST', subPath, { json: { kind: 'link', url: 'https://padlet.com/example/board' } });
  eq(ok.status, 201, '링크');
  subLink = ok.data.sub;
  eq((await trainee.json('POST', subPath, { json: { kind: 'link', url: 'javascript:alert(1)' } })).status, 400, 'javascript:');
  eq((await trainee.json('POST', subPath, { json: { kind: 'divider', title: 'x' } })).status, 400, '구분선');
  eq((await trainee.json('POST', subPath, { json: { kind: 'text', text: '   ' } })).status, 400, '빈 글');
});

await test('강사·입장 안 한 사람·다른 방 연수생은 이 방에 제출 못 함', async () => {
  eq((await admin.json('POST', subPath, { json: { kind: 'text', text: 'x' } })).status, 401, '강사');
  eq((await outsider.json('POST', subPath, { json: { kind: 'text', text: 'x' } })).status, 401, '외부인');
  const other = new Client(fakeIp());
  await other.json('POST', '/api/join', { json: { code: roomB.code, nickname: '옆방' } });
  eq((await other.json('POST', subPath, { json: { kind: 'text', text: 'x' } })).status, 401, '다른 방');
  eq((await other.json('POST', `/api/rooms/${roomA.id}/sub/files`, { body: Buffer.from('x') })).status, 401, '다른 방 파일');
});

await test('연수생은 강사용 올리기 주소를 못 씀 → 401', async () => {
  const r = await trainee.json('POST', `/api/rooms/${roomA.id}/files`, { body: Buffer.from('x') });
  eq(r.status, 401, '상태');
});

await test('파일 보내기 → 강사와 보낸 본인만 받음 (다른 연수생·외부인 403)', async () => {
  const file = await uploadSimple(trainee, roomA.id, subBuf, '과제-김선생.pdf', 'application/pdf', {
    base: `/api/rooms/${roomA.id}/sub`,
  });
  eq(file.owner, traineeId, '파일 주인');
  const r = await trainee.json('POST', subPath, { json: { kind: 'file', fileId: file.id } });
  eq(r.status, 201, '제출');
  subFile = r.data.sub;
  const path = `/f/${roomA.id}/u/${traineeId}/${file.id}/x.pdf`;
  const mine = await download(trainee, path);
  eq(mine.res.status, 200, '본인');
  eq(sha(mine.buf), sha(subBuf), '내용 일치');
  eq((await download(admin, path)).res.status, 200, '강사');
  eq((await download(trainee2, path)).res.status, 403, '다른 연수생');
  eq((await download(outsider, path)).res.status, 403, '외부인');
  eq((await download(trainee2, `/f/${roomA.id}/u/${trainee2Id}/${file.id}`)).res.status, 404, '주인 바꿔치기');
  eq((await download(trainee2, `/f/${roomA.id}/${file.id}`)).res.status, 404, '연수방 주소로 바꿔치기');
});

await test('남의 파일로 제출·자료 만들기 불가 / 같은 파일 두 번 제출 불가', async () => {
  const theirs = await uploadSimple(trainee2, roomA.id, Buffer.from('이선생 파일'), 'b.txt', 'text/plain', {
    base: `/api/rooms/${roomA.id}/sub`,
  });
  eq((await trainee.json('POST', subPath, { json: { kind: 'file', fileId: theirs.id } })).status, 400, '남의 파일');
  eq(
    (await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'file', fileId: theirs.id } })).status,
    400,
    '강사가 연수생 파일로 자료 만들기',
  );
  eq((await trainee.json('POST', subPath, { json: { kind: 'file', fileId: subFile.file.id } })).status, 400, '두 번 제출');
});

await test('연수생 파일은 하나에 100MB까지 → 넘으면 413', async () => {
  const r = await trainee.json('POST', `/api/rooms/${roomA.id}/sub/uploads`, {
    json: { name: '큰 영상.mp4', size: 100 * 1024 * 1024 + 1, type: 'video/mp4' },
  });
  eq(r.status, 413, '상태');
  eq(r.data.message, '파일 하나에 100MB까지 보낼 수 있어요.', '문구');
});

await test('연수생 큰 파일(25MB, 조각 올리기) → 제출 + 내용 일치', async () => {
  const buf = randomBytes(25 * 1024 * 1024);
  const r = await uploadMultipart(trainee, roomA.id, buf, '실습 녹화.mp4', 'video/mp4', { base: `/api/rooms/${roomA.id}/sub` });
  eq(r.status, 200, `완료 ${JSON.stringify(r.data)}`);
  eq(r.data.file.owner, traineeId, '파일 주인');
  const sub = await trainee.json('POST', subPath, { json: { kind: 'video', fileId: r.data.file.id } });
  eq(sub.status, 201, '제출');
  const got = await download(admin, `/f/${roomA.id}/u/${traineeId}/${r.data.file.id}`);
  eq(sha(got.buf), sha(buf), '강사가 받은 내용');
  eq((await trainee.json('DELETE', `${subPath}/${sub.data.sub.id}`)).status, 200, '정리');
});

let sharedItem;
await test('강사가 제출을 모두에게 공유(이름과 함께) → 복사본이 모두에게, 보낸 사람 표시', async () => {
  const r = await admin.json('POST', `${subPath}/${subFile.id}/share`, { json: { showName: true } });
  eq(r.status, 201, '상태');
  sharedItem = r.data.item;
  eq(sharedItem.from, '김선생', '보낸 사람');
  eq(sharedItem.file.owner, undefined, '복사본은 연수방 자료');
  assert(sharedItem.file.id !== subFile.file.id, '다른 파일');
  eq(r.data.sub.sharedItemId, sharedItem.id, '공유 표시');
  eq(r.data.sub.read, true, '공유하면 확인함');
  await t2Ws.waitFor((e) => e.t === 'item:add' && e.item.id === sharedItem.id);
  await traineeWs.waitFor((e) => e.t === 'sub:update' && e.sub.id === subFile.id && e.sub.sharedItemId === sharedItem.id);
  const got = await download(trainee2, `/f/${roomA.id}/${sharedItem.file.id}/x.pdf`);
  eq(got.res.status, 200, '다른 연수생도 받음');
  eq(sha(got.buf), sha(subBuf), '내용 같음');
});

await test('이름 없이 공유 → 보낸 사람 표시 없음', async () => {
  const r = await admin.json('POST', `${subPath}/${subText.id}/share`, { json: { showName: false } });
  eq(r.status, 201, '상태');
  eq(r.data.item.from, undefined, 'from');
  eq(r.data.item.text, subText.text, '글');
  eq((await trainee.json('POST', `${subPath}/${subText.id}/share`, { json: {} })).status, 401, '연수생은 공유 못 함');
});

await test('원본 제출을 지워도 공유한 자료는 남음', async () => {
  eq((await trainee.json('DELETE', `${subPath}/${subFile.id}`)).status, 200, '삭제');
  await adminWs.waitFor((e) => e.t === 'sub:remove' && e.id === subFile.id);
  eq((await download(admin, `/f/${roomA.id}/u/${traineeId}/${subFile.file.id}`)).res.status, 404, '원본 파일 삭제');
  eq((await download(trainee2, `/f/${roomA.id}/${sharedItem.file.id}`)).res.status, 200, '공유본 유지');
});

await test('확인함 표시 → 본인에게 반영 / 연수생은 못 함 / 이상한 ID 400', async () => {
  const r = await admin.json('POST', `${subPath}/read`, { json: { ids: [subLink.id] } });
  eq(r.status, 200, '상태');
  eq(r.data.count, 1, '바뀐 수');
  await traineeWs.waitFor((e) => e.t === 'sub:update' && e.sub.id === subLink.id && e.sub.read === true);
  eq((await admin.json('POST', `${subPath}/read`, { json: { ids: [subLink.id] } })).data.count, 0, '두 번째는 0');
  eq((await trainee.json('POST', `${subPath}/read`, { json: { ids: [subLink.id] } })).status, 401, '연수생');
  eq((await admin.json('POST', `${subPath}/read`, { json: { ids: ['../x'] } })).status, 400, '이상한 ID');
  eq((await admin.json('POST', `${subPath}/read`, { json: { ids: [] } })).status, 400, '빈 목록');
});

await test('남의 제출은 못 지움(404) / 강사는 지울 수 있음', async () => {
  eq((await trainee2.json('DELETE', `${subPath}/${subLink.id}`)).status, 404, '다른 연수생');
  eq((await outsider.json('DELETE', `${subPath}/${subLink.id}`)).status, 401, '외부인');
  eq((await admin.json('DELETE', `${subPath}/${subLink.id}`)).status, 200, '강사');
  await traineeWs.waitFor((e) => e.t === 'sub:remove' && e.id === subLink.id);
});

await test('다시 접속하면 제출 목록: 강사는 모두, 연수생은 자기 것만', async () => {
  await trainee2.json('POST', subPath, { json: { kind: 'text', text: '이선생 소감' } });
  const a = admin.ws(roomA.id, 'admin');
  const all = (await a.snapshot()).subs;
  const t = trainee2.ws(roomA.id, 'trainee');
  const mine = (await t.snapshot()).subs;
  assert(all.some((x) => x.clientId === traineeId) && all.some((x) => x.clientId === trainee2Id), '강사: 모두');
  assert(mine.length >= 1 && mine.every((x) => x.clientId === trainee2Id), '연수생: 자기 것만');
  a.close();
  t.close();
});

await test('1분에 20개 넘게 보내면 → 429', async () => {
  const fast = new Client(fakeIp());
  eq((await fast.json('POST', '/api/join', { json: { code: roomA.code, nickname: '빠른손' } })).status, 200, '입장');
  let last;
  for (let i = 0; i < 21; i++) {
    last = await fast.json('POST', subPath, { json: { kind: 'text', text: `${i}` } });
    if (last.status !== 201) break;
  }
  eq(last.status, 429, '상태');
});

console.log('\n[자료 고치기·순서·열기 알림]');

let linkItem;
await test('글 고치기 → 연수생 화면에 반영 / 빈 글은 400', async () => {
  const r = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: { text: '고친 글' } });
  eq(r.status, 200, '상태');
  eq(r.data.item.text, '고친 글', '내용');
  await traineeWs.waitFor((e) => e.t === 'item:update' && e.item.id === firstItem.id && e.item.text === '고친 글');
  eq((await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: { text: '  ' } })).status, 400, '빈 글');
  eq((await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: { title: 'x' } })).status, 400, '글에는 제목 없음');
  eq((await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: {} })).status, 400, '바꿀 것 없음');
  eq((await trainee.json('PATCH', `/api/rooms/${roomA.id}/items/${firstItem.id}`, { json: { text: 'x' } })).status, 401, '연수생');
});

await test('링크 제목·설명 고치기, 비우면 지워짐', async () => {
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'link', url: 'https://example.com/quiz' } });
  linkItem = r.data.item;
  const e1 = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json: { title: '3교시 퀴즈', text: '10분 안에' } });
  eq(e1.data.item.title, '3교시 퀴즈', '제목');
  eq(e1.data.item.text, '10분 안에', '설명');
  const e2 = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json: { title: '', text: '' } });
  eq(e2.data.item.title, undefined, '제목 지움');
  eq(e2.data.item.text, undefined, '설명 지움');
});

await test('위·아래로 옮기기 → 두 자료의 순서가 바뀌어 연수생에게 반영', async () => {
  const before = linkItem;
  const up = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json: { move: 'up' } });
  eq(up.status, 200, '상태');
  assert(up.data.item.pos < before.pos, '위로 감');
  await traineeWs.waitFor((e) => e.t === 'item:update' && e.item.id === linkItem.id && e.item.pos === up.data.item.pos);
  const swapped = await traineeWs.waitFor((e) => e.t === 'item:update' && e.item.id !== linkItem.id && e.item.pos === before.pos);
  assert(swapped, '자리를 바꾼 자료도 반영');
  const down = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json: { move: 'down' } });
  eq(down.data.item.pos, before.pos, '제자리');
});

await test('맨 위·맨 아래·끌어 놓기(바로 위로) → 순서 반영, 다른 목록·없는 자리는 막음', async () => {
  // 보낸 자료(연수생에게 보이는 것)만 위치 순서대로
  const order = async () => {
    const w = admin.ws(roomA.id, 'admin');
    const snap = await w.snapshot();
    w.close();
    return snap.items.filter((i) => !i.hidden).sort((x, y) => x.pos - y.pos).map((i) => i.id);
  };
  const patch = (json) => admin.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json });
  const start = await order();
  assert(start.length >= 3 && start.at(-1) === linkItem.id, '처음엔 맨 끝');
  const top = await patch({ move: 'top' });
  eq(top.status, 200, '맨 위 상태');
  eq((await order())[0], linkItem.id, '맨 위로');
  await traineeWs.waitFor((e) => e.t === 'item:update' && e.item.id === linkItem.id && e.item.pos === top.data.item.pos);
  const again = await patch({ move: 'top' });
  eq(again.data.item.pos, top.data.item.pos, '이미 맨 위면 그대로');
  // 끌어 놓기: 세 번째 자료 바로 위로 → 두 번째 자리
  const now = await order();
  const third = now[2];
  const before = await patch({ before: third });
  eq(before.status, 200, '바로 위로 상태');
  const after = await order();
  eq(after.indexOf(linkItem.id) + 1, after.indexOf(third), '고른 자료 바로 위');
  // 같은 자리에 여러 번 끼워도(사이 값이 촘촘해져도) 순서가 맞음
  const other = after.find((id) => id !== linkItem.id && id !== third);
  // 두 자료를 번갈아 같은 자료 바로 위로 → 끼울 때마다 사이가 절반 (30번쯤에서 번호 다시 매기기)
  for (let i = 0; i < 40; i++) {
    eq((await patch({ before: third })).status, 200, `반복 ${i}`);
    const o = await admin.json('PATCH', `/api/rooms/${roomA.id}/items/${other}`, { json: { before: third } });
    eq(o.status, 200, `반복 다른 자료 ${i}`);
  }
  const dense = await order();
  eq(dense.indexOf(other) + 1, dense.indexOf(third), '여러 번 뒤에도 바로 위');
  eq(dense.indexOf(linkItem.id) + 1, dense.indexOf(other), '여러 번 뒤에도 두 자료 순서');
  eq(new Set(dense).size, start.length, '자료 수 그대로');
  eq((await patch({ before: linkItem.id })).status, 200, '자기 자신 위 = 그대로');
  eq((await patch({ before: 'nope' })).status, 400, '잘못된 id');
  eq((await patch({ before: 'zzzzzzzzzzzz' })).status, 400, '없는 자료');
  const queued = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'text', text: '보낼 준비 자료', hidden: true } });
  eq((await patch({ before: queued.data.item.id })).status, 400, '보낼 준비 목록으로는 못 옮김');
  eq((await admin.json('DELETE', `/api/rooms/${roomA.id}/items/${queued.data.item.id}`)).status, 200, '시험 자료 지움');
  eq((await trainee.json('PATCH', `/api/rooms/${roomA.id}/items/${linkItem.id}`, { json: { move: 'top' } })).status, 401, '연수생은 못 옮김');
  const bottom = await patch({ move: 'bottom' });
  eq(bottom.status, 200, '맨 아래 상태');
  eq((await order()).at(-1), linkItem.id, '맨 아래로 (처음 자리)');
});

await test('링크 열기 알림 → 연수생에게만 / 링크가 아니면 404 / 연수생은 못 보냄', async () => {
  const r = await admin.json('POST', `/api/rooms/${roomA.id}/items/${linkItem.id}/push`);
  eq(r.status, 200, '상태');
  const got = await traineeWs.waitFor((e) => e.t === 'link:push' && e.item.id === linkItem.id);
  eq(got.ev.item.url, 'https://example.com/quiz', '주소');
  await sleep(200);
  assert(!adminWs.msgs.some((m) => m.ev.t === 'link:push'), '강사 화면에는 안 뜸');
  eq((await admin.json('POST', `/api/rooms/${roomA.id}/items/${firstItem.id}/push`)).status, 404, '글');
  eq((await trainee.json('POST', `/api/rooms/${roomA.id}/items/${linkItem.id}/push`)).status, 401, '연수생');
});

console.log('\n[연결 점검]');

await test('연결 점검: 위치·내려받기·올리기 (크기 제한)', async () => {
  const probe = new Client(fakeIp());
  const info = await probe.json('GET', '/api/check');
  eq(info.status, 200, '위치');
  assert(typeof info.data.colo === 'string', 'colo');
  const down = await download(probe, '/api/check/down?mb=2');
  eq(down.res.status, 200, '내려받기');
  eq(down.buf.length, 2 * 1024 * 1024, '크기');
  eq(down.res.headers.get('cache-control'), 'no-store', '저장 안 함');
  const up = await probe.json('POST', '/api/check/up', { body: randomBytes(1024 * 1024) });
  eq(up.status, 200, '올리기');
  eq(up.data.bytes, 1024 * 1024, '받은 크기');
  eq((await probe.json('POST', '/api/check/up', { body: randomBytes(17 * 1024 * 1024) })).status, 413, '너무 큼');
  eq((await probe.json('POST', '/api/check/up', { body: Buffer.from('x'), origin: 'https://evil.example' })).status, 403, '다른 사이트');
});

console.log('\n[목록 나눠 보내기·삭제]');

await test('자료가 많으면 접속 직후 목록을 여러 번에 나눠 보냄', async () => {
  const longText = '가나다라마바사 '.repeat(2300).slice(0, 18000);
  for (let i = 0; i < 12; i++) {
    const r = await admin.json('POST', `/api/rooms/${roomA.id}/items`, { json: { kind: 'text', text: `${i} ${longText}` } });
    eq(r.status, 201, `긴 글 ${i}`);
  }
  const sock = trainee.ws(roomA.id, 'trainee');
  const snap = await sock.snapshot();
  assert(snap.chunks >= 2, `나눠 보낸 횟수 ${snap.chunks}`);
  const visible = (await admin.ws(roomA.id, 'admin').snapshot()).items.filter((i) => !i.hidden).length;
  eq(snap.items.length, visible, '받은 자료 수');
  sock.close();
});

await test('자료 삭제 → 연수생 화면에서 사라지고 파일도 삭제, 저장량 감소', async () => {
  const before = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  const r = await admin.json('DELETE', `/api/rooms/${roomA.id}/items/${smallItem.id}`);
  eq(r.status, 200, '상태');
  await traineeWs.waitFor((e) => e.t === 'item:remove' && e.id === smallItem.id);
  const { res } = await download(trainee, `/f/${roomA.id}/${smallItem.file.id}`);
  eq(res.status, 404, '파일 삭제됨');
  const after = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  eq(before - after, small.length, '줄어든 저장량');
});

await test('입장코드 바꾸기 → 옛 코드 거절, 이미 들어온 연수생은 유지', async () => {
  const r = await admin.json('PATCH', `/api/admin/rooms/${roomA.id}`, { json: { code: 'random' } });
  eq(r.status, 200, '상태');
  assert(r.data.room.code !== roomA.code, '코드 바뀜');
  eq((await new Client(fakeIp()).json('POST', '/api/join', { json: { code: roomA.code, nickname: 'x' } })).status, 404, '옛 코드');
  eq((await new Client(fakeIp()).json('POST', '/api/join', { json: { code: r.data.room.code, nickname: 'x' } })).status, 200, '새 코드');
  eq((await trainee.json('GET', '/api/me')).status, 200, '기존 연수생');
  roomA = r.data.room;
});

await test('연수방 삭제 → 연수생에게 알림·연결 종료, 파일·입장 모두 사라짐', async () => {
  const leftover = await uploadSimple(admin, roomA.id, randomBytes(2048), '남은 파일.bin', 'application/octet-stream');
  eq((await download(admin, `/f/${roomA.id}/${leftover.id}`)).res.status, 200, '지우기 전 파일');
  const usage = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  const r = await admin.json('DELETE', `/api/admin/rooms/${roomA.id}`);
  eq(r.status, 200, '상태');
  await traineeWs.waitFor((e) => e.t === 'room:closed');
  eq(await traineeWs.closed, 4404, '연결 닫힘 코드');
  const me = await trainee.json('GET', '/api/me');
  eq(me.data.error, 'room_closed', '연수생 상태');
  const after = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  assert(after < usage, '저장량 줄어듦');
  eq((await new Client(fakeIp()).json('POST', '/api/join', { json: { code: roomA.code, nickname: 'x' } })).status, 404, '옛 코드');
  // 방의 파일은 장부가 곧바로 차례로 지움 (몇 초 안에)
  let gone = 0;
  for (let i = 0; i < 20 && gone !== 404; i++) {
    await sleep(500);
    gone = (await download(admin, `/f/${roomA.id}/${leftover.id}`)).res.status;
  }
  eq(gone, 404, '저장소에서도 파일이 지워짐');
  eq((await admin.json('DELETE', `/api/admin/rooms/${roomB.id}`)).status, 200, 'B방 정리');
});

console.log('\n[실습 사이트·HTML 미리 보기·보관·복제]');

const IFRAME = { 'Sec-Fetch-Dest': 'iframe' };
const roomC = (await admin.json('POST', '/api/admin/rooms', { json: { name: '점검용 3단계 1기' } })).data.room;
const cTrainee = new Client(fakeIp());
const cTrainee2 = new Client(fakeIp());
await cTrainee.json('POST', '/api/join', { json: { code: roomC.code, nickname: '박선생' } });
await cTrainee2.json('POST', '/api/join', { json: { code: roomC.code, nickname: '최선생' } });
const cWs = cTrainee.ws(roomC.id, 'trainee');
await cWs.snapshot();
const htmlBuf = Buffer.from('<!doctype html><html><body><h1>안녕 미리 보기</h1><script>document.title="ok"</script></body></html>');
let htmlItem;
let textHtmlItem;
let cBytes = 0;

await test('실습 사이트 주소 등록 → 연수생 화면에 바로 반영, /api/me 에도', async () => {
  const r = await admin.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { practiceUrl: 'https://chatgpt.com/' } });
  eq(r.status, 200, '상태');
  eq(r.data.room.practiceUrl, 'https://chatgpt.com/', '저장된 주소');
  await cWs.waitFor((e) => e.t === 'room:update' && e.room.practiceUrl === 'https://chatgpt.com/');
  eq((await cTrainee.json('GET', '/api/me')).data.room.practiceUrl, 'https://chatgpt.com/', 'me');
  eq((await admin.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { practiceUrl: 'javascript:alert(1)' } })).status, 400, '위험한 주소');
  eq((await cTrainee.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { practiceUrl: 'https://x.com/' } })).status, 401, '연수생');
});

await test('실습 사이트 지우기(빈 값) → 연수생에게 반영', async () => {
  const r = await admin.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { practiceUrl: '' } });
  eq(r.status, 200, '상태');
  eq(r.data.room.practiceUrl, undefined, '지워짐');
  await cWs.waitFor((e) => e.t === 'room:update' && !e.room.practiceUrl);
  await admin.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { practiceUrl: 'https://gemini.google.com/' } });
});

await test('안내판: 강사가 쓰면 연수생에게 바로, 고치면 또 바로, 새로 들어온 사람도 받음', async () => {
  const r = await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: '지금 할 일\n1. 프롬프트 붙여넣기' } });
  eq(r.status, 200, '상태');
  eq(r.data.notice.text, '지금 할 일\n1. 프롬프트 붙여넣기', '저장된 글');
  await cWs.waitFor((e) => e.t === 'notice' && e.notice?.text === '지금 할 일\n1. 프롬프트 붙여넣기');
  const r2 = await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: '지금 할 일\n2. 결과 보내기' } });
  assert(r2.data.notice.updatedAt >= r.data.notice.updatedAt, '바뀐 시각');
  await cWs.waitFor((e) => e.t === 'notice' && e.notice?.text === '지금 할 일\n2. 결과 보내기');
  const late = cTrainee2.ws(roomC.id, 'trainee');
  const snap = await late.snapshot();
  late.close();
  eq(snap.hello.notice?.text, '지금 할 일\n2. 결과 보내기', '새로 들어온 사람');
});

await test('안내판 검사: 연수생은 못 씀(401) / 2000자 넘으면 400 / 빈 글이면 내림', async () => {
  eq((await cTrainee.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: '해킹' } })).status, 401, '연수생');
  eq((await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: 'x'.repeat(2001) } })).status, 400, '너무 김');
  eq((await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: 7 } })).status, 400, '글이 아님');
  eq((await admin.json('PUT', `/api/admin/rooms/zzzzzzzzzz/notice`, { json: { text: 'x' } })).status, 404, '없는 방');
  const r = await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: '   ' } });
  eq(r.status, 200, '내리기');
  eq(r.data.notice, null, '없음');
  await cWs.waitFor((e) => e.t === 'notice' && e.notice === null);
  await admin.json('PUT', `/api/admin/rooms/${roomC.id}/notice`, { json: { text: '다음 기수에도 그대로' } });
});

await test('HTML 파일 미리 보기: 쌤드롭 안의 틀에서만, 격리(sandbox)·저장 안 함', async () => {
  const file = await uploadSimple(admin, roomC.id, htmlBuf, '내 첫 웹페이지.html', 'text/html');
  const r = await admin.json('POST', `/api/rooms/${roomC.id}/items`, { json: { kind: 'file', fileId: file.id } });
  eq(r.status, 201, '자료 만들기');
  htmlItem = r.data.item;
  cBytes += htmlBuf.length;
  const path = `/f/${roomC.id}/${file.id}/page.html?view=html`;
  const { res, buf } = await download(cTrainee, path, IFRAME);
  eq(res.status, 200, '연수생 미리 보기');
  eq(sha(buf), sha(htmlBuf), '내용');
  assert(/^text\/html/.test(res.headers.get('content-type') ?? ''), `형식 ${res.headers.get('content-type')}`);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert(/sandbox allow-scripts/.test(csp) && !/allow-same-origin/.test(csp), `격리: ${csp}`);
  assert(csp.includes("frame-ancestors 'self'"), `다른 사이트 틀 금지: ${csp}`);
  eq(res.headers.get('cache-control'), 'no-store', '저장 안 함');
  eq(res.headers.get('x-content-type-options'), 'nosniff', 'nosniff');
});

await test('HTML 미리 보기 주소를 직접 열면 거절(403) / 외부인 거절 / 일반 받기는 내려받기', async () => {
  const path = `/f/${roomC.id}/${htmlItem.file.id}/page.html`;
  eq((await download(cTrainee, `${path}?view=html`)).res.status, 403, '주소 직접');
  eq((await download(cTrainee, `${path}?view=html`, { 'Sec-Fetch-Dest': 'document' })).res.status, 403, '새 탭');
  const out = (await download(outsider, `${path}?view=html`, IFRAME)).res.status;
  assert(out === 401 || out === 403, `외부인 ${out}`);
  const plain = await download(cTrainee, path);
  eq(plain.res.status, 200, '받기');
  assert((plain.res.headers.get('content-disposition') ?? '').startsWith('attachment'), 'HTML은 내려받기로만');
});

await test('HTML이 아닌 파일은 미리 보기 안 됨(415)', async () => {
  const buf = randomBytes(2000);
  const file = await uploadSimple(admin, roomC.id, buf, '표.xlsx', '');
  const r = await admin.json('POST', `/api/rooms/${roomC.id}/items`, { json: { kind: 'file', fileId: file.id } });
  eq(r.status, 201, '자료');
  cBytes += buf.length;
  eq((await download(cTrainee, `/f/${roomC.id}/${file.id}/x?view=html`, IFRAME)).res.status, 415, '상태');
});

await test('HTML 코드 글 미리 보기 (``` 감싼 것도) / 보낼 준비 자료는 연수생 404', async () => {
  const code = '```html\n<!doctype html><h1>코드 글</h1>\n```';
  const r = await admin.json('POST', `/api/rooms/${roomC.id}/items`, { json: { kind: 'text', text: code } });
  textHtmlItem = r.data.item;
  const res = await download(cTrainee, `/api/rooms/${roomC.id}/items/${textHtmlItem.id}/html`, IFRAME);
  eq(res.res.status, 200, '상태');
  eq(res.buf.toString(), '<!doctype html><h1>코드 글</h1>', '``` 벗김');
  assert((res.res.headers.get('content-security-policy') ?? '').includes('sandbox'), '격리');
  eq((await download(cTrainee, `/api/rooms/${roomC.id}/items/${textHtmlItem.id}/html`)).res.status, 403, '직접 열기');
  eq((await download(outsider, `/api/rooms/${roomC.id}/items/${textHtmlItem.id}/html`, IFRAME)).res.status, 401, '외부인');
  const hidden = await admin.json('POST', `/api/rooms/${roomC.id}/items`, { json: { kind: 'text', text: '<p>준비</p>', hidden: true } });
  eq((await download(cTrainee, `/api/rooms/${roomC.id}/items/${hidden.data.item.id}/html`, IFRAME)).res.status, 404, '숨긴 자료');
  eq((await download(admin, `/api/rooms/${roomC.id}/items/${hidden.data.item.id}/html`, IFRAME)).res.status, 200, '강사는 봄');
});

await test('제출한 HTML 글 미리 보기: 강사·보낸 본인만 (다른 연수생 404)', async () => {
  const r = await cTrainee.json('POST', `/api/rooms/${roomC.id}/subs`, { json: { kind: 'text', text: '<div>내 과제</div>' } });
  eq(r.status, 201, '제출');
  const p = `/api/rooms/${roomC.id}/subs/${r.data.sub.id}/html`;
  eq((await download(admin, p, IFRAME)).res.status, 200, '강사');
  eq((await download(cTrainee, p, IFRAME)).res.status, 200, '본인');
  eq((await download(cTrainee2, p, IFRAME)).res.status, 404, '다른 연수생');
});

let sharedC;
await test('연수방 목록에 연수방마다 쓰는 저장 공간 표시', async () => {
  // 연수생 파일 제출을 이름과 함께 공유 → 복제할 때 '공유 자료'로 구분됨
  const subBuf2 = randomBytes(4096);
  const f = await uploadSimple(cTrainee, roomC.id, subBuf2, '과제.png', 'image/png', { base: `/api/rooms/${roomC.id}/sub` });
  const sub = await cTrainee.json('POST', `/api/rooms/${roomC.id}/subs`, { json: { kind: 'file', fileId: f.id } });
  const sh = await admin.json('POST', `/api/rooms/${roomC.id}/subs/${sub.data.sub.id}/share`, { json: { showName: true } });
  eq(sh.status, 201, '공유');
  sharedC = sh.data.item;
  const room = (await admin.json('GET', '/api/admin/rooms')).data.rooms.find((x) => x.id === roomC.id);
  eq(room.bytes, cBytes + subBuf2.length * 2, '이 방 파일 크기(제출 원본 + 공유 복사본)');
});

let dupRoom;
await test('복제 준비: 자료별 크기·공유 자료 표시 + 남은 공간', async () => {
  const r = await admin.json('GET', `/api/admin/rooms/${roomC.id}/copy-plan`);
  eq(r.status, 200, '상태');
  const ids = r.data.items.map((i) => i.id);
  assert(ids.includes(htmlItem.id) && ids.includes(sharedC.id), '자료 목록');
  eq(r.data.items.find((i) => i.id === htmlItem.id).bytes, htmlBuf.length, 'HTML 파일 크기');
  eq(r.data.items.find((i) => i.id === sharedC.id).shared, true, '공유 자료 표시');
  eq(r.data.items.find((i) => i.id === htmlItem.id).shared, false, '강사 자료');
  assert(r.data.usage.cap > 0, '저장 공간');
  eq((await cTrainee.json('GET', `/api/admin/rooms/${roomC.id}/copy-plan`)).status, 401, '연수생');
});

await test('복제: 새 입장코드·실습 사이트 그대로, 자료는 보낼 준비로 복사 (파일 내용 같음)', async () => {
  const r = await admin.json('POST', `/api/admin/rooms/${roomC.id}/duplicate`, { json: { name: '점검용 3단계 2기' } });
  eq(r.status, 201, '상태');
  dupRoom = r.data.room;
  assert(dupRoom.code !== roomC.code, '새 코드');
  eq(dupRoom.practiceUrl, 'https://gemini.google.com/', '실습 사이트');
  const before = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  const plan = (await admin.json('GET', `/api/admin/rooms/${roomC.id}/copy-plan`)).data.items.filter((i) => !i.shared);
  const imp = await admin.json('POST', `/api/admin/rooms/${dupRoom.id}/import`, {
    json: { from: roomC.id, ids: plan.map((i) => i.id), queue: true },
  });
  eq(imp.status, 200, '복사');
  eq(imp.data.added, plan.length, '복사한 수');
  const ws = admin.ws(dupRoom.id, 'admin');
  const snap = await ws.snapshot();
  ws.close();
  eq(snap.items.length, plan.length, '새 방 자료 수');
  assert(snap.items.every((i) => i.hidden), '모두 보낼 준비');
  assert(!snap.items.some((i) => i.from), '공유 자료 제외');
  eq(snap.subs.length, 0, '제출함은 복사 안 함');
  eq(snap.hello.notice?.text, '다음 기수에도 그대로', '안내판도 복사');
  const copy = snap.items.find((i) => i.file?.name === '내 첫 웹페이지.html');
  assert(copy && copy.file.id !== htmlItem.file.id, '새 파일');
  const { buf } = await download(admin, `/f/${dupRoom.id}/${copy.file.id}/x`);
  eq(sha(buf), sha(htmlBuf), '파일 내용');
  const after = (await admin.json('GET', '/api/admin/rooms')).data.usage.used;
  eq(after - before, plan.reduce((n, i) => n + i.bytes, 0), '늘어난 저장량');
});

await test('복제 가져오기 검사: 21개 이상·같은 방·연수생 → 거절', async () => {
  const ids = Array.from({ length: 21 }, () => htmlItem.id);
  eq((await admin.json('POST', `/api/admin/rooms/${dupRoom.id}/import`, { json: { from: roomC.id, ids } })).status, 400, '21개');
  eq((await admin.json('POST', `/api/admin/rooms/${roomC.id}/import`, { json: { from: roomC.id, ids: [htmlItem.id] } })).status, 400, '같은 방');
  eq((await cTrainee.json('POST', `/api/admin/rooms/${dupRoom.id}/import`, { json: { from: roomC.id, ids: [htmlItem.id] } })).status, 401, '연수생');
  const gone = await admin.json('POST', `/api/admin/rooms/${dupRoom.id}/import`, { json: { from: roomC.id, ids: ['zzzzzzzzzzzzzzzz'] } });
  assert(gone.status === 200 || gone.status === 400, `없는 자료 ${gone.status}`);
});

let codeC;
await test('보관: 입장코드가 풀리고 다른 방이 같은 코드를 쓸 수 있음, 연수생에게 바로 알림', async () => {
  codeC = roomC.code;
  const r = await admin.json('POST', `/api/admin/rooms/${roomC.id}/archive`);
  eq(r.status, 200, '상태');
  assert(r.data.room.archivedAt > 0, '보관 시각');
  eq(r.data.room.code, codeC, '예전 코드 기억');
  await cWs.waitFor((e) => e.t === 'room:update' && e.room.archived === true);
  eq((await new Client(fakeIp()).json('POST', '/api/join', { json: { code: codeC, nickname: 'x' } })).status, 404, '새 입장 막힘');
  const taker = await admin.json('PATCH', `/api/admin/rooms/${dupRoom.id}`, { json: { code: codeC } });
  eq(taker.status, 200, '다른 방이 그 코드를 씀');
});

await test('보관한 방: 연수생은 보기·받기만 (보내기·파일 올리기 409), 강사는 그대로', async () => {
  const me = await cTrainee.json('GET', '/api/me');
  eq(me.status, 200, 'me');
  eq(me.data.room.archived, true, '보관 표시');
  eq((await download(cTrainee, `/f/${roomC.id}/${htmlItem.file.id}/x`)).res.status, 200, '받기');
  eq((await cTrainee.json('POST', `/api/rooms/${roomC.id}/subs`, { json: { kind: 'text', text: '늦은 과제' } })).status, 409, '보내기');
  const up = await cTrainee.json('POST', `/api/rooms/${roomC.id}/sub/files`, {
    body: randomBytes(100),
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'a.png' },
  });
  eq(up.status, 409, '파일 올리기');
  eq((await admin.json('PATCH', `/api/admin/rooms/${roomC.id}`, { json: { code: await unusedCode() } })).status, 409, '보관 중 코드 바꾸기');
  const w = cTrainee.ws(roomC.id, 'trainee');
  const snap = await w.snapshot();
  w.close();
  eq(snap.hello.room.archived, true, '다시 접속해도 보관 표시');
  const list = (await admin.json('GET', '/api/admin/rooms')).data.rooms.find((x) => x.id === roomC.id);
  assert(list.archivedAt > 0, '목록에 보관 표시');
});

await test('다시 열기: 예전 코드를 다른 방이 쓰면 새 코드 / 비어 있으면 그대로', async () => {
  const r = await admin.json('POST', `/api/admin/rooms/${roomC.id}/restore`);
  eq(r.status, 200, '상태');
  eq(r.data.sameCode, false, '예전 코드는 사용 중');
  assert(r.data.room.code !== codeC && /^\d{4}$/.test(r.data.room.code), '새 코드');
  eq(r.data.room.archivedAt, undefined, '보관 풀림');
  await cWs.waitFor((e) => e.t === 'room:update' && !e.room.archived);
  eq((await new Client(fakeIp()).json('POST', '/api/join', { json: { code: r.data.room.code, nickname: 'x' } })).status, 200, '새 코드로 입장');
  eq((await cTrainee.json('POST', `/api/rooms/${roomC.id}/subs`, { json: { kind: 'text', text: '다시 보냄' } })).status, 201, '다시 보내기');
  const again = await admin.json('POST', `/api/admin/rooms/${dupRoom.id}/archive`);
  const back = await admin.json('POST', `/api/admin/rooms/${dupRoom.id}/restore`);
  eq(back.data.sameCode, true, '비어 있으면 그대로');
  eq(back.data.room.code, again.data.room.code, '같은 코드');
});

cWs.close();
await test('점검용 연수방 정리', async () => {
  eq((await admin.json('DELETE', `/api/admin/rooms/${roomC.id}`)).status, 200, 'C');
  eq((await admin.json('DELETE', `/api/admin/rooms/${dupRoom.id}`)).status, 200, '복제본');
});

adminWs?.close();

if (WITH_RATE_LIMIT) {
  console.log('\n[무작위 대입 차단]');

  await test('입장코드 30번 틀리면 → 429, 다른 IP는 영향 없음', async () => {
    const ip = fakeIp();
    const attacker = new Client(ip);
    let last;
    for (let i = 0; i < 31; i++) {
      last = await attacker.json('POST', '/api/join', { json: { code: await unusedCode(), nickname: 'x' } });
      if (last.status === 429) break;
    }
    eq(last.status, 429, '상태');
    const r = await admin.json('POST', '/api/admin/rooms', { json: { name: '차단 점검' } });
    const ok = await new Client(`203.0.113.${randomInt(1, 250)}`).json('POST', '/api/join', {
      json: { code: r.data.room.code, nickname: 'x' },
    });
    eq(ok.status, 200, '다른 IP');
    await admin.json('DELETE', `/api/admin/rooms/${r.data.room.id}`);
  });

  await test('같은 와이파이(IP)에서 입장 성공이 있으면 → 오타 허용이 늘어남', async () => {
    const ip = `192.0.2.${randomInt(1, 250)}`;
    const r = await admin.json('POST', '/api/admin/rooms', { json: { name: '공유 IP 점검' } });
    // 같은 공유기로 20명 입장 → 허용 30 + 20×2 = 70번
    for (let i = 0; i < 20; i++) {
      const ok = await new Client(ip).json('POST', '/api/join', { json: { code: r.data.room.code, nickname: `p${i}` } });
      eq(ok.status, 200, `입장 ${i + 1}`);
    }
    const typo = new Client(ip);
    let n = 0;
    let last;
    for (; n < 80; n++) {
      last = await typo.json('POST', '/api/join', { json: { code: await unusedCode(), nickname: 'x' } });
      if (last.status === 429) break;
    }
    eq(n, 70, '막히기 전 오타 수');
    await admin.json('DELETE', `/api/admin/rooms/${r.data.room.id}`);
  });

  await test('연결 점검 속도 재기 60번 넘으면 → 429', async () => {
    const probe = new Client(fakeIp());
    let last;
    for (let i = 0; i < 61; i++) {
      last = await probe.req('GET', '/api/check/down?mb=1');
      await last.arrayBuffer();
      if (last.status === 429) break;
    }
    eq(last.status, 429, '상태');
  });

  await test('관리자 비밀번호 10번 틀리면 → 맞는 비밀번호도 429', async () => {
    const attacker = new Client(fakeIp());
    for (let i = 0; i < 10; i++) await attacker.json('POST', '/api/admin/login', { json: { password: `guess-${i}` } });
    eq((await attacker.json('POST', '/api/admin/login', { json: { password: PASSWORD } })).status, 429, '상태');
  });
}

console.log(`\n결과: ${passed}개 통과, ${failed}개 실패`);
for (const n of notes) console.log(`  · ${n}`);
process.exit(failed > 0 ? 1 : 0);
