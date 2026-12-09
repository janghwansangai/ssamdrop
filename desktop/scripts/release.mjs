// 만든 설치 파일을 쌤드롭 사이트의 다운로드 폴더(public/download)로 옮기고 latest.json을 새로 씀.
// 순서: npm run build:mac → npm run build:win → npm run release → (사이트 폴더에서) npm run deploy
// 한쪽만 만들었으면 그쪽만 바뀌고, 다른 쪽은 이전 파일을 그대로 둠.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tauri = join(here, '..', 'src-tauri');
const out = join(here, '..', '..', 'public', 'download');
const LIMIT = 25 * 1024 * 1024; // Cloudflare 정적 파일 한 개 최대 크기

const { version } = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));

/** 빌드 폴더에서 확장자가 맞는 가장 최근 파일 */
function newest(dir, ext) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(ext) && f.includes(version))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0] ?? null;
}

const targets = {
  mac: {
    src: newest(join(tauri, 'target', 'universal-apple-darwin', 'release', 'bundle', 'dmg'), '.dmg'),
    name: `SsamDrop-Sidebar-${version}-Mac.dmg`,
  },
  windows: {
    src: newest(join(tauri, 'target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis'), '-setup.exe'),
    name: `SsamDrop-Sidebar-${version}-Windows-Setup.exe`,
  },
};

mkdirSync(out, { recursive: true });
const latestPath = join(out, 'latest.json');
const prev = existsSync(latestPath) ? JSON.parse(readFileSync(latestPath, 'utf8')) : {};
const latest = { version };
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`;
let changed = 0;

for (const [os, t] of Object.entries(targets)) {
  if (!t.src) {
    if (prev[os] && existsSync(join(out, prev[os].file))) {
      latest[os] = prev[os];
      console.log(`· ${os}: 새 설치 파일이 없어 이전 것(${prev[os].file})을 그대로 둠`);
    } else {
      console.log(`· ${os}: 설치 파일 없음 — 사이트에는 '준비 중'으로 보여요`);
    }
    continue;
  }
  const size = statSync(t.src).size;
  if (size > LIMIT) {
    console.error(`✗ ${os}: ${mb(size)} — 25MB를 넘어 사이트에 올릴 수 없어요`);
    process.exit(1);
  }
  // 같은 운영체제의 예전 설치 파일은 지움 (사이트 용량 아끼기)
  const ext = t.name.slice(t.name.lastIndexOf('.'));
  const tag = os === 'mac' ? '-Mac' : '-Windows';
  for (const f of readdirSync(out)) {
    if (f !== t.name && f.startsWith('SsamDrop-Sidebar-') && f.includes(tag) && f.endsWith(ext)) rmSync(join(out, f));
  }
  copyFileSync(t.src, join(out, t.name));
  latest[os] = { file: t.name, size };
  changed++;
  console.log(`✓ ${os}: ${t.name} (${mb(size)})`);
}

writeFileSync(latestPath, JSON.stringify(latest, null, 2) + '\n');
console.log(`\nlatest.json → 버전 ${version}${changed ? '' : ' (바뀐 설치 파일 없음)'}`);
console.log('사이트 폴더에서 npm run deploy 하면 다운로드 메뉴에 반영돼요.');
