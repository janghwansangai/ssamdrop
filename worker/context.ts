import { HttpError } from './http';

export interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  exec: ExecutionContext;
}

export type Handler = (c: Ctx) => Promise<Response>;

/**
 * Durable Object는 처음 만들어질 때 자리가 정해지고 옮겨지지 않음.
 * 한국 연수장 기준으로 아시아·태평양에 두도록 지정 (파일 저장소 R2도 apac).
 * 그렇지 않으면 처음 요청이 들어온 곳(해외를 거치는 회선이면 미국 등)에 자리 잡음.
 */
const PLACE = { locationHint: 'apac' } as const;

/** 연수방 목록·입장코드·저장 용량을 관리하는 단 하나의 Durable Object */
export function registry(env: Env) {
  // 이름의 '-apac': 배포 첫날 위치 지정 없이 미국에 만들어진 빈 저장소를 쓰지 않으려고 새 이름으로 시작
  return env.REGISTRY.get(env.REGISTRY.idFromName('registry-apac'), PLACE);
}

/** 연수방마다 하나씩 있는 Durable Object (실시간 연결·자료 보관) */
export function roomStub(env: Env, roomId: string) {
  return env.ROOM.get(env.ROOM.idFromName(roomId), PLACE);
}

/** Cloudflare가 넣어 주는 접속 IP (사용자가 위조할 수 없음) */
export function clientIp(req: Request): string {
  return req.headers.get('CF-Connecting-IP') ?? 'local';
}

/** 다른 사이트에서 보낸 요청(CSRF) 차단: Origin이 있으면 이 사이트 주소와 같아야 함 */
export function checkOrigin(req: Request, url: URL): void {
  const origin = req.headers.get('Origin');
  if (!origin) return;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'bad_origin', '허용되지 않은 요청이에요.');
  }
  if (host !== url.host && host !== req.headers.get('Host')) {
    throw new HttpError(403, 'bad_origin', '허용되지 않은 요청이에요.');
  }
}
