// desktop/release/ 묶음을 공개 저장소의 GitHub Releases에 올림 (gh 명령 필요: brew install gh → gh auth login)
//
//   npm run publish
//
// 올리면 바로 공개돼요: 사이트의 [사이드바 받기] 창이 새 설치 파일을 보여 주고,
// 이미 설치한 사이드바(0.2 이상)는 몇 시간 안에 새 버전을 받아 두었다가 다시 켤 때 바뀌어요.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'janghwansangai/ssamdrop';
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'release');

function stop(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!existsSync(join(out, 'latest.json'))) stop('먼저 npm run release 로 묶음을 만들어 주세요');
const { version } = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
const files = readdirSync(out)
  .filter((f) => f !== 'notes.md')
  .map((f) => join(out, f));
if (!files.some((f) => f.endsWith('.dmg')) || !files.some((f) => f.endsWith('.exe'))) stop('설치 파일이 모자라요');
// 비밀값이 섞여 들어가지 않게
if (files.some((f) => /\.(key|pem|password)$|\.dev\.vars|\.env/.test(f))) stop('올리면 안 되는 파일이 있어요');

try {
  execFileSync('gh', ['auth', 'status'], { stdio: 'ignore' });
} catch {
  stop('gh 로그인이 필요해요: gh auth login');
}

execFileSync(
  'gh',
  [
    'release',
    'create',
    `v${version}`,
    ...files,
    '--repo',
    REPO,
    '--title',
    `쌤드롭 ${version}`,
    '--notes-file',
    join(out, 'notes.md'),
    '--latest',
  ],
  { stdio: 'inherit' },
);
console.log(`\n✓ https://github.com/${REPO}/releases/tag/v${version}`);
