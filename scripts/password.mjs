// 점검 스크립트용 강사 비밀번호
//  - 내 컴퓨터(localhost) 점검: .dev.vars 의 개발용 비밀번호를 씀
//  - 인터넷 주소(BASE=https://...) 점검: 터미널에서 직접 입력 (화면에 보이지 않고, 어디에도 저장하지 않음)

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

function isLocal(base) {
  const { hostname } = new URL(base);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
    // 물음은 이미 화면에 나갔으니, 이후 입력하는 글자는 보여 주지 않음
    rl._writeToOutput = () => {};
  });
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

export async function adminPassword(base) {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  if (isLocal(base)) {
    const m = readFileSync('.dev.vars', 'utf8').match(/^ADMIN_PASSWORD=(.*)$/m);
    if (!m) throw new Error('.dev.vars 에 ADMIN_PASSWORD가 없어요');
    return m[1].trim();
  }
  if (!process.stdin.isTTY) stop('인터넷 주소를 점검할 때는 터미널에서 직접 실행해 강사 비밀번호를 입력해 주세요.');
  const pw = await askHidden(`${new URL(base).host} 강사 비밀번호 (입력해도 화면에 보이지 않아요): `);
  if (!pw) stop('비밀번호를 입력하지 않았어요.');
  return pw;
}
