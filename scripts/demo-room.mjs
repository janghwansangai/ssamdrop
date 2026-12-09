// 연습용 연수방 만들기 (예시 자료 포함) — 수업 전에 연수생 화면을 미리 볼 때
//   npm run demo                 → 연습용 연수방을 만들고 입장코드를 알려 줌
//   npm run demo -- --archive 1234 → 그 입장코드의 연수방을 보관 (연수가 끝난 뒤 연수생 화면 미리 보기)
// 기본 주소: http://localhost:5173 (다른 주소는 BASE=https://... 로 지정)

import { adminPassword } from './password.mjs';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const ORIGIN = new URL(BASE).origin;
const archiveAt = process.argv.indexOf('--archive');
const ARCHIVE_CODE = archiveAt > 0 ? process.argv[archiveAt + 1] : null;


let cookie = '';
async function call(method, path, { json, body, headers = {} } = {}) {
  const h = { Origin: ORIGIN, ...headers };
  if (cookie) h.Cookie = cookie;
  if (json !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const res = await fetch(BASE + path, { method, headers: h, body });
  for (const c of res.headers.getSetCookie()) cookie = c.split(';')[0];
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${data?.message ?? ''}`);
  return data;
}

const SAMPLE_PAGE = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>나의 첫 웹페이지</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, sans-serif;
         background: linear-gradient(135deg, #eef0ff, #fdf2f8); color: #1f2937; }
  .card { padding: 32px 36px; border-radius: 20px; background: #fff; box-shadow: 0 20px 50px -20px #4f46e566; text-align: center; }
  button { margin-top: 12px; padding: 10px 22px; border: 0; border-radius: 12px; background: #4f46e5; color: #fff; font-size: 16px; cursor: pointer; }
</style>
</head>
<body>
  <div class="card">
    <h1>안녕하세요 👋</h1>
    <p>AI와 함께 만든 첫 웹페이지예요.</p>
    <button id="b">눌러 보기</button>
    <p id="n">0번 눌렀어요</p>
  </div>
  <script>
    let n = 0;
    document.getElementById('b').onclick = () => {
      n++;
      document.getElementById('n').textContent = n + '번 눌렀어요';
    };
  </script>
</body>
</html>
`;

const SAMPLE_CODE = `\`\`\`html
<!doctype html>
<html lang="ko">
<body style="font-family: system-ui; text-align: center; padding: 40px">
  <h2>오늘의 퀴즈 🎯</h2>
  <p>프롬프트에 꼭 들어가면 좋은 것은?</p>
  <button onclick="alert('역할·맥락·원하는 형식!')">정답 보기</button>
</body>
</html>
\`\`\``;

await call('POST', '/api/admin/login', { json: { password: await adminPassword(BASE) } });

if (ARCHIVE_CODE) {
  const { rooms } = await call('GET', '/api/admin/rooms');
  const target = rooms.find((r) => r.code === ARCHIVE_CODE && !r.archivedAt);
  if (!target) throw new Error(`입장코드 ${ARCHIVE_CODE}인 연수방이 없어요.`);
  await call('POST', `/api/admin/rooms/${target.id}/archive`);
  console.log(`\n보관했어요: ${target.name} (강사 화면에서 [다시 열기]로 되살릴 수 있어요)`);
  process.exit(0);
}

const d = new Date();
const stamp = `${d.getMonth() + 1}월 ${d.getDate()}일 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
const { room } = await call('POST', '/api/admin/rooms', { json: { name: `연습용 연수방 (${stamp})` } });
await call('PATCH', `/api/admin/rooms/${room.id}`, { json: { practiceUrl: 'https://chatgpt.com/' } });

const post = (json) => call('POST', `/api/rooms/${room.id}/items`, { json });
await post({ kind: 'divider', title: '1차시 · 프롬프트 기초' });
await post({
  kind: 'text',
  text: '너는 초등학교 5학년 담임 선생님이야. 학생들이 흥미를 느낄 수 있는 과학 실험 3가지를 준비물과 함께 표로 정리해 줘.',
});
await post({ kind: 'link', url: 'https://chatgpt.com/', title: 'ChatGPT — 오늘 실습할 사이트' });
const page = Buffer.from(SAMPLE_PAGE);
const { file } = await call('POST', `/api/rooms/${room.id}/files`, {
  body: page,
  headers: { 'Content-Type': 'text/html', 'X-File-Name': encodeURIComponent('나의 첫 웹페이지.html') },
});
await post({ kind: 'file', fileId: file.id, text: '[미리 보기]를 누르면 바로 실행돼요.' });
await post({ kind: 'text', text: SAMPLE_CODE });
await call('PUT', `/api/admin/rooms/${room.id}/notice`, {
  json: { text: '지금 할 일 (10:20까지)\n1. 왼쪽 ChatGPT에 아래 프롬프트를 붙여 넣어요\n2. 나온 표를 [강사님께 보내기]로 보내 주세요' },
});

console.log(`\n연습용 연수방을 만들었어요: ${room.name}`);
console.log(`입장코드: ${room.code}   (연수생 화면: ${BASE}/)`);
console.log('다 보면 강사 화면에서 이 연수방을 지우면 돼요.');
