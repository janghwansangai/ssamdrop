// 사이드바 설치 파일 만들기 — 쌤드롭 서버 꾸러미를 넣고, 자동 업데이트용 서명까지
//
//   npm run build:mac   (맥: 인텔·애플 칩 모두 되는 .dmg)
//   npm run build:win   (윈도우: 맥에서 cargo-xwin으로 만드는 설치 .exe)
//
// 서명 열쇠는 이 PC에만 있어요: ~/.tauri/ssamdrop-updater.key (+ .password)
// 저장소에 올리거나 다른 사람에게 보내지 마세요. 잃어버리면 이미 설치한 사이드바가 새 버전을 받지 못해요 (새로 설치해야 함).

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2];
if (target !== 'mac' && target !== 'win') {
  console.error('사용법: node scripts/build.mjs mac | win');
  process.exit(1);
}

const keyPath = join(homedir(), '.tauri', 'ssamdrop-updater.key');
const pwPath = join(homedir(), '.tauri', 'ssamdrop-updater.password');
if (!existsSync(keyPath)) {
  console.error(`✗ 자동 업데이트 서명 열쇠가 없어요: ${keyPath}`);
  console.error('  처음 한 번만: npx tauri signer generate -w ~/.tauri/ssamdrop-updater.key');
  console.error('  그다음 ~/.tauri/ssamdrop-updater.key.pub 내용을 src-tauri/tauri.conf.json의 plugins.updater.pubkey에 넣어요.');
  process.exit(1);
}

const env = {
  ...process.env,
  TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: existsSync(pwPath) ? readFileSync(pwPath, 'utf8').trim() : '',
};

// ① 쌤드롭 서버 꾸러미 (사이드바의 '내 연수 서버 만들기'가 씀)
execSync('node ../scripts/pack-server.mjs', { cwd: desktop, stdio: 'inherit' });

// ② 설치 파일
if (target === 'mac') {
  execSync('npx tauri build --target universal-apple-darwin --bundles app,dmg', { cwd: desktop, stdio: 'inherit', env });
} else {
  execSync('npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis', {
    cwd: desktop,
    stdio: 'inherit',
    env: { ...env, LC_ALL: 'en_US.UTF-8', PATH: `/opt/homebrew/opt/llvm/bin:${process.env.PATH}` },
  });
}
console.log(`\n✓ ${target === 'mac' ? '맥' : '윈도우'} 설치 파일을 만들었어요. 둘 다 만들었으면 npm run release`);
