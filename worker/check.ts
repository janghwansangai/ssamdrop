import type { CheckInfo } from '../shared/types';
import { clientIp, type Ctx, registry } from './context';
import { HttpError, json } from './http';

// 연결 점검 (/check 화면용): 어느 Cloudflare 데이터센터로 연결되는지, 내려받기·올리기 속도.
// 로그인 없이 쓸 수 있으므로 크기를 작게 제한하고, 속도 재기는 IP마다 횟수를 제한함.

const MB = 1024 * 1024;
const MAX_DOWN_MB = 25;
const MAX_UP = 16 * MB;

export function checkInfo(c: Ctx): Response {
  const cf = (c.req as Request & { cf?: { colo?: unknown; country?: unknown } }).cf;
  const info: CheckInfo = {
    colo: typeof cf?.colo === 'string' ? cf.colo : '?',
    country: typeof cf?.country === 'string' ? cf.country : '?',
  };
  return json(info);
}

async function guard(c: Ctx): Promise<void> {
  if (!(await registry(c.env).checkAllowed(clientIp(c.req)))) {
    throw new HttpError(429, 'rate_limited', '점검을 너무 자주 했어요. 10분 뒤에 다시 해 주세요.');
  }
}

/** 내려받기 속도 재기: 압축되지 않는 무작위 데이터를 mb만큼 보냄 */
export async function checkDown(c: Ctx): Promise<Response> {
  await guard(c);
  const asked = Number(c.url.searchParams.get('mb'));
  const mb = Number.isFinite(asked) ? Math.min(MAX_DOWN_MB, Math.max(1, Math.round(asked))) : 10;
  const total = mb * MB;
  const block = new Uint8Array(MB);
  for (let i = 0; i < block.length; i += 65_536) crypto.getRandomValues(block.subarray(i, i + 65_536));
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent >= total) {
        ctrl.close();
        return;
      }
      ctrl.enqueue(block.slice());
      sent += block.length;
    },
  });
  return new Response(body.pipeThrough(new FixedLengthStream(total)), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** 올리기 속도 재기: 받은 만큼 세고 버림 */
export async function checkUp(c: Ctx): Promise<Response> {
  const declared = Number(c.req.headers.get('Content-Length') ?? '0');
  if (declared > MAX_UP) throw new HttpError(413, 'too_large', '요청이 너무 커요.');
  await guard(c);
  let bytes = 0;
  const reader = c.req.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_UP) {
        await reader.cancel();
        throw new HttpError(413, 'too_large', '요청이 너무 커요.');
      }
    }
  }
  return json({ bytes });
}
