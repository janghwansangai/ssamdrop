// 사이드바 프로그램 안에 넣을 '쌤드롭 서버 꾸러미'를 만듦 → desktop/server/
// 사이드바의 '내 연수 서버 만들기'·'내 서버도 새 버전으로'가 이 꾸러미를 선생님 Cloudflare 계정에 올림.
//
//   node scripts/pack-server.mjs        (사이트를 새로 빌드한 뒤 꾸러미를 만듦)
//
// 꾸러미 안:
//   server.json  — 버전·호환 날짜·Durable Objects·이주(migrations)·정적 파일 목록(지문 포함)
//   worker/      — 서버 코드 (index.js)
//   assets/      — 화면 파일 (index.html, 글꼴, 아이콘 …)
// 비밀값 파일(.dev.vars)·소스맵·wrangler.json은 절대 넣지 않음.

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const out = join(root, 'desktop', 'server');
const MAX_ASSET = 25 * 1024 * 1024; // Cloudflare 정적 파일 한 개 최대 크기
const MAX_ASSETS = 20_000; // 무료 플랜 정적 파일 개수 한도

/** 꾸러미에 절대 넣지 않는 이름 */
const NEVER = [/^\.dev\.vars/, /^\.env/, /\.map$/, /^wrangler\.json$/, /\.pem$/, /\.key$/];

function stop(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isSymbolicLink()) return [];
    return d.isDirectory() ? walk(p) : [p];
  });
}

const version = readFileSync(join(root, 'shared', 'version.ts'), 'utf8').match(/APP_VERSION = '([^']+)'/)?.[1];
if (!version) stop('shared/version.ts 에서 버전을 찾지 못했어요');

console.log('· 사이트 빌드');
execSync('npm run build', { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });

const workerDir = readdirSync(dist, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== 'client' && existsSync(join(dist, d.name, 'wrangler.json')))
  .map((d) => join(dist, d.name))[0];
if (!workerDir) stop('dist 안에서 서버 빌드(wrangler.json)를 찾지 못했어요');
const cfg = JSON.parse(readFileSync(join(workerDir, 'wrangler.json'), 'utf8'));
const clientDir = join(workerDir, cfg.assets?.directory ?? '../client');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'worker'), { recursive: true });
mkdirSync(join(out, 'assets'), { recursive: true });
writeFileSync(
  join(out, 'README.md'),
  '# 쌤드롭 서버 꾸러미\n\n`node scripts/pack-server.mjs`가 만드는 폴더예요. 사이드바 프로그램 안에 들어가요 (직접 고치지 마세요).\n',
);

// ── 서버 코드 ──
const modules = [];
for (const file of walk(workerDir)) {
  const name = relative(workerDir, file).split(sep).join('/');
  if (NEVER.some((r) => r.test(name.split('/').pop()))) continue;
  if (!/\.(m?js|wasm|txt|bin)$/.test(name)) continue;
  mkdirSync(dirname(join(out, 'worker', name)), { recursive: true });
  copyFileSync(file, join(out, 'worker', name));
  modules.push({ name, type: name.endsWith('.wasm') ? 'wasm' : /\.m?js$/.test(name) ? 'esm' : 'data' });
}
if (!modules.some((m) => m.name === cfg.main)) stop(`서버 시작 파일(${cfg.main})이 없어요`);

// ── 화면 파일 ──
// wrangler와 같은 규칙: .assetsignore에 적힌 것과 _headers·_redirects·.assetsignore는 올리지 않음 (_headers 내용은 설정으로 보냄)
const ignore = new Set(['.assetsignore', '_headers', '_redirects']);
if (existsSync(join(clientDir, '.assetsignore'))) {
  for (const line of readFileSync(join(clientDir, '.assetsignore'), 'utf8').split(/\r?\n/)) {
    if (line.trim()) ignore.add(line.trim().replace(/^\//, ''));
  }
}
const assets = [];
for (const file of walk(clientDir)) {
  const rel = relative(clientDir, file).split(sep).join('/');
  const base = rel.split('/').pop();
  if (ignore.has(rel) || ignore.has(base) || NEVER.some((r) => r.test(base))) continue;
  const size = statSync(file).size;
  if (size > MAX_ASSET) stop(`화면 파일이 너무 커요 (25MB 넘음): ${rel}`);
  const content = readFileSync(file);
  // Cloudflare 정적 파일 지문: (내용을 base64로 + 확장자)의 SHA-256 앞 32자 (공식 문서의 직접 올리기 예시와 같음)
  const hash = createHash('sha256')
    .update(content.toString('base64') + extname(file).slice(1))
    .digest('hex')
    .slice(0, 32);
  mkdirSync(dirname(join(out, 'assets', rel)), { recursive: true });
  copyFileSync(file, join(out, 'assets', rel));
  assets.push({ path: `/${rel}`, file: rel, hash, size });
}
if (assets.length > MAX_ASSETS) stop(`화면 파일이 너무 많아요 (${assets.length}개)`);
if (!assets.some((a) => a.path === '/index.html')) stop('index.html이 없어요');

const readOpt = (name) => (existsSync(join(clientDir, name)) ? readFileSync(join(clientDir, name), 'utf8') : null);

const server = {
  app: 'ssamdrop',
  version,
  script_name: 'ssamdrop',
  compatibility_date: cfg.compatibility_date,
  compatibility_flags: cfg.compatibility_flags ?? [],
  main_module: cfg.main,
  modules,
  durable_objects: (cfg.durable_objects?.bindings ?? []).map((b) => ({ name: b.name, class_name: b.class_name })),
  migrations: cfg.migrations ?? [],
  assets_config: {
    not_found_handling: cfg.assets?.not_found_handling ?? 'none',
    run_worker_first: cfg.assets?.run_worker_first ?? false,
    _headers: readOpt('_headers'),
    _redirects: readOpt('_redirects'),
  },
  assets,
};
if (server.durable_objects.length === 0 || server.migrations.length === 0) stop('Durable Objects 설정을 찾지 못했어요');
if ((cfg.r2_buckets ?? []).length > 0) stop('R2를 켠 채로는 꾸러미를 만들 수 없어요 (선생님 계정엔 R2가 없음)');

writeFileSync(join(out, 'server.json'), `${JSON.stringify(server, null, 2)}\n`);
const total = assets.reduce((n, a) => n + a.size, 0);
console.log(
  `✓ 서버 꾸러미 ${version}: 서버 코드 ${modules.length}개, 화면 파일 ${assets.length}개 (${(total / 1024 / 1024).toFixed(1)}MB) → desktop/server/`,
);
