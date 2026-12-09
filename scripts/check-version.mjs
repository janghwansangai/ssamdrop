// 서버(shared/version.ts)와 사이드바 프로그램(tauri.conf.json·Cargo.toml·package.json)의 버전이 같은지 확인
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const site = /APP_VERSION = '([^']+)'/.exec(read('shared/version.ts'))?.[1];
const found = {
  'shared/version.ts': site,
  'desktop/src-tauri/tauri.conf.json': JSON.parse(read('desktop/src-tauri/tauri.conf.json')).version,
  'desktop/src-tauri/Cargo.toml': /^version = "([^"]+)"/m.exec(read('desktop/src-tauri/Cargo.toml'))?.[1],
  'desktop/package.json': JSON.parse(read('desktop/package.json')).version,
};
const wrong = Object.entries(found).filter(([, v]) => v !== site);
if (!site || wrong.length > 0) {
  console.error('✗ 버전이 서로 달라요:');
  for (const [f, v] of Object.entries(found)) console.error(`  ${f}: ${v}`);
  process.exit(1);
}
console.log(`✓ 버전 ${site} (서버·사이드바 같음)`);
