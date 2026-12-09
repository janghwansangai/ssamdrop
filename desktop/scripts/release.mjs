// 만든 설치 파일을 desktop/release/ 에 모으고 latest.json을 씀 (공개 저장소 GitHub Releases에 올릴 묶음)
//
//   npm run build:mac → npm run build:win → npm run release -- "이번에 바뀐 점" → (확인 뒤) npm run publish
//
// latest.json 하나를 두 곳이 같이 씀:
//   - 쌤드롭 사이트의 [사이드바 받기] 창 (version · mac · windows)
//   - 사이드바 자동 업데이트 (version · notes · pub_date · platforms — 서명 포함)

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'janghwansangai/ssamdrop';

const here = dirname(fileURLToPath(import.meta.url));
const tauri = join(here, '..', 'src-tauri');
const out = join(here, '..', 'release');
const { version } = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));
const base = `https://github.com/${REPO}/releases/download/v${version}/`;
const notes = process.argv.slice(2).join(' ').trim() || `쌤드롭 사이드바 ${version}`;

function stop(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

/** 빌드 폴더에서 이름 끝이 맞는 가장 최근 파일 */
function newest(dir, suffix, needVersion = true) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(suffix) && (!needVersion || f.includes(version)))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0] ?? null;
}

const macDir = join(tauri, 'target', 'universal-apple-darwin', 'release', 'bundle');
const winDir = join(tauri, 'target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis');
const files = {
  macDmg: newest(join(macDir, 'dmg'), '.dmg'),
  // 맥 자동 업데이트용 (.app을 묶은 것 — 이름에 버전이 없음)
  macUpdate: newest(join(macDir, 'macos'), '.app.tar.gz', false),
  winSetup: newest(winDir, '-setup.exe'),
};
if (!files.macDmg || !files.macUpdate) stop('맥 설치 파일이 없어요. 먼저 npm run build:mac');
if (!files.winSetup) stop('윈도우 설치 파일이 없어요. 먼저 npm run build:win');
for (const f of [files.macUpdate, files.winSetup]) {
  if (!existsSync(`${f}.sig`)) stop(`서명 파일(.sig)이 없어요: ${f} — npm run build:mac / build:win 으로 다시 만들어 주세요`);
}
// 맥 업데이트 묶음이 이번 버전으로 만든 것인지 (dmg와 같은 때 만든 것)
if (Math.abs(statSync(files.macUpdate).mtimeMs - statSync(files.macDmg).mtimeMs) > 30 * 60 * 1000) {
  stop('맥 자동 업데이트 묶음이 dmg와 다른 때 만든 것 같아요. npm run build:mac 으로 다시 만들어 주세요');
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`;

function put(src, name) {
  copyFileSync(src, join(out, name));
  const size = statSync(src).size;
  console.log(`✓ ${name} (${mb(size)})`);
  return { file: name, size, url: base + name };
}
const sig = (src) => readFileSync(`${src}.sig`, 'utf8').trim();

const mac = put(files.macDmg, `SsamDrop-Sidebar-${version}-Mac.dmg`);
const macUpdate = put(files.macUpdate, `SsamDrop-Sidebar-${version}-Mac.app.tar.gz`);
const windows = put(files.winSetup, `SsamDrop-Sidebar-${version}-Windows-Setup.exe`);

const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  mac,
  windows,
  platforms: {
    // 맥은 인텔·애플 칩이 같은 파일 (universal)
    'darwin-aarch64': { url: macUpdate.url, signature: sig(files.macUpdate) },
    'darwin-x86_64': { url: macUpdate.url, signature: sig(files.macUpdate) },
    'windows-x86_64': { url: windows.url, signature: sig(files.winSetup) },
  },
};
writeFileSync(join(out, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
writeFileSync(join(out, 'notes.md'), `${notes}\n`);
console.log(`\nlatest.json → 버전 ${version}`);
console.log('desktop/release/ 를 확인한 뒤 npm run publish 하면 공개 저장소 Releases에 올라가요.');
