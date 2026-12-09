import { DIST_LATEST_URL } from '../shared/dist';
import type { DistFile, DistLatest, Hello, ServerSettings } from '../shared/types';
import { APP_VERSION } from '../shared/version';
import { requireAdmin } from './auth';
import { type Ctx, registry, roomStub } from './context';
import { HttpError, json, readJson, validUrl } from './http';

// 이 서버 자체에 대한 것: 쌤드롭 서버 확인(/api/hello), ⚙ 서버 설정(짧은 주소), 사이드바 새 버전 정보.

const SHORT_URL = 'shortUrl';
const MAX_SHORT_URL = 300;

/**
 * 쌤드롭 서버 확인 — 로그인 없이 누구나.
 * 사이드바 프로그램이 처음 보는 주소에 연결하기 전에 '쌤드롭 서버가 맞는지' 여기로 확인하고,
 * 화면은 입장 안내에 보여 줄 짧은 주소를 여기서 받아 감.
 */
export async function hello(c: Ctx): Promise<Response> {
  const shortUrl = await registry(c.env).getSetting(SHORT_URL);
  const body: Hello = { app: 'ssamdrop', version: APP_VERSION };
  if (shortUrl) body.shortUrl = shortUrl;
  return json(body);
}

async function settingsOf(c: Ctx): Promise<ServerSettings> {
  const [shortUrl, latest] = await Promise.all([registry(c.env).getSetting(SHORT_URL), fetchDist()]);
  const out: ServerSettings = { version: APP_VERSION };
  if (shortUrl) out.shortUrl = shortUrl;
  if (latest) out.latest = latest.version;
  return out;
}

export async function getSettings(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  return json(await settingsOf(c));
}

/** 짧은 주소: 'hwansang.kr/s/drop'처럼 https:// 없이 넣어도 됨, 비우면 지움 */
/** 짧은 주소: https만 (https:// 없이 넣어도 됨), 점이 있는 진짜 주소, 아이디·암호 없음 */
function shortUrlOf(raw: string): string {
  const bad = () => new HttpError(400, 'bad_url', '짧은 주소가 올바르지 않아요. 예) bit.ly/우리연수');
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https:\/\//i.test(raw)) throw bad();
  const href = validUrl(/^https:\/\//i.test(raw) ? raw : `https://${raw}`, MAX_SHORT_URL);
  const u = new URL(href);
  if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password || u.port) throw bad();
  return href;
}

export async function putSettings(c: Ctx): Promise<Response> {
  await requireAdmin(c.req, c.env);
  const body = await readJson<{ shortUrl?: unknown }>(c.req, 4096);
  if (body.shortUrl !== undefined) {
    let value: string | null = null;
    if (body.shortUrl !== null) {
      if (typeof body.shortUrl !== 'string') throw new HttpError(400, 'bad_url', '짧은 주소가 올바르지 않아요.');
      const raw = body.shortUrl.trim();
      if (raw) value = shortUrlOf(raw);
    }
    await registry(c.env).setSetting(SHORT_URL, value);
  }
  return json(await settingsOf(c));
}

// ───────── 사이드바 설치 파일·새 버전 (공용 배포 창구) ─────────

function cleanFile(raw: unknown, base: string): DistFile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const f = raw as { file?: unknown; size?: unknown; url?: unknown };
  if (typeof f.file !== 'string' || !/^[\w.-]{1,200}$/.test(f.file)) return undefined;
  if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size <= 0) return undefined;
  let url: URL;
  try {
    url = new URL(typeof f.url === 'string' ? f.url : f.file, base);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  return { file: f.file, size: f.size, url: url.href };
}

/** 받은 latest.json에서 필요한 값만 꺼냄 (모양이 이상하면 없는 것으로) */
export function cleanDist(raw: unknown, base: string): DistLatest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { version?: unknown; windows?: unknown; mac?: unknown };
  if (typeof r.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(r.version)) return null;
  const out: DistLatest = { version: r.version };
  const windows = cleanFile(r.windows, base);
  const mac = cleanFile(r.mac, base);
  if (windows) out.windows = windows;
  if (mac) out.mac = mac;
  return out;
}

/** 공용 배포 창구의 latest.json — Cloudflare가 10분 동안 기억해 둠 (화면이 열릴 때마다 받으러 가지 않게) */
async function fetchDist(): Promise<DistLatest | null> {
  if (!DIST_LATEST_URL) return null;
  try {
    const res = await fetch(DIST_LATEST_URL, { cf: { cacheTtl: 600, cacheEverything: true } });
    if (!res.ok) return null;
    return cleanDist(await res.json(), DIST_LATEST_URL);
  } catch {
    return null;
  }
}

/** 받기 창·사이드바 '새 버전' 표시용. 아직 배포 창구가 없으면 { } */
export async function dist(): Promise<Response> {
  return json((await fetchDist()) ?? {});
}

/** 문자열 비교 (걸린 시간으로 열쇠를 짐작하지 못하게) */
function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

/**
 * 지금 접속한 연수생 수 — 사이드바의 [내 서버도 새 버전으로]가 바꾸기 전에 확인함.
 * 서버를 만들 때 사이드바가 넣어 둔 열쇠(UPDATE_KEY)를 아는 쪽만 볼 수 있음. 열쇠가 없는 서버는 이 주소가 없음.
 */
export async function live(c: Ctx): Promise<Response> {
  const key = (c.env as Env & { UPDATE_KEY?: string }).UPDATE_KEY ?? '';
  if (key.length < 32) throw new HttpError(404, 'not_found', '요청한 주소를 찾을 수 없어요.');
  if (!sameText(c.req.headers.get('X-Ssamdrop-Key') ?? '', key)) {
    throw new HttpError(401, 'unauthorized', '열쇠가 맞지 않아요.');
  }
  const ids = (await registry(c.env).openRoomIds()).slice(0, 100);
  const counts = await Promise.all(ids.map((id) => roomStub(c.env, id).liveCount()));
  return json({ people: counts.reduce((a, b) => a + b, 0), rooms: counts.filter((n) => n > 0).length });
}
