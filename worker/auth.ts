import { HttpError } from './http';

// 로그인 정보는 서버 비밀값(SESSION_SECRET)으로 서명한 토큰을 httpOnly 쿠키에 담아요.
// 브라우저 자바스크립트는 쿠키를 읽을 수 없어서(XSS 방어) localStorage보다 안전합니다.

export const TRAINEE_COOKIE = 'sd_t';
export const ADMIN_COOKIE = 'sd_a';

export interface TraineeSession {
  k: 't';
  /** 연수방 ID */
  r: string;
  /** 브라우저(연수생) ID */
  c: string;
  /** 닉네임 */
  n: string;
  exp: number;
}

export interface AdminSession {
  k: 'a';
  exp: number;
}

const encoder = new TextEncoder();
let cachedKey: { secret: string; key: CryptoKey } | null = null;

export function requireSecrets(env: Env): { adminPassword: string; sessionSecret: string } {
  const adminPassword = env.ADMIN_PASSWORD ?? '';
  const sessionSecret = env.SESSION_SECRET ?? '';
  if (adminPassword.length < 8 || sessionSecret.length < 32) {
    throw new HttpError(503, 'not_configured', '서버 비밀값이 아직 설정되지 않았어요.');
  }
  return { adminPassword, sessionSecret };
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  cachedKey = { secret, key };
  return key;
}

function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function signToken(payload: TraineeSession | AdminSession, secret: string): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body));
  return `${body}.${toBase64Url(sig)}`;
}

async function verifyToken(token: string, secret: string): Promise<Record<string, unknown> | null> {
  const [body, sig] = token.split('.');
  if (!body || !sig || token.length > 2048) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64Url(sig), encoder.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as Record<string, unknown>;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function isHttps(req: Request): boolean {
  return new URL(req.url).protocol === 'https:';
}

export function setCookie(name: string, value: string, maxAgeMs: number, req: Request): string {
  const secure = isHttps(req) ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

export function clearCookie(name: string, req: Request): string {
  const secure = isHttps(req) ? '; Secure' : '';
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/** 비밀값이 너무 짧으면(설정 실수) 어떤 토큰도 믿지 않음 */
function usableSecret(env: Env): string | null {
  const secret = env.SESSION_SECRET;
  return typeof secret === 'string' && secret.length >= 32 ? secret : null;
}

export async function getAdminSession(req: Request, env: Env): Promise<AdminSession | null> {
  const token = getCookie(req, ADMIN_COOKIE);
  const secret = usableSecret(env);
  if (!token || !secret) return null;
  const p = await verifyToken(token, secret);
  return p && p.k === 'a' ? (p as unknown as AdminSession) : null;
}

export async function getTraineeSession(req: Request, env: Env): Promise<TraineeSession | null> {
  const token = getCookie(req, TRAINEE_COOKIE);
  const secret = usableSecret(env);
  if (!token || !secret) return null;
  const p = await verifyToken(token, secret);
  if (!p || p.k !== 't' || typeof p.r !== 'string' || typeof p.c !== 'string' || typeof p.n !== 'string') return null;
  return p as unknown as TraineeSession;
}

export async function requireAdmin(req: Request, env: Env): Promise<void> {
  if (!(await getAdminSession(req, env))) {
    throw new HttpError(401, 'unauthorized', '관리자 로그인이 필요해요.');
  }
}

/** 비밀번호 비교: 길이·내용에 따라 걸리는 시간이 달라지지 않게 해시 후 일정 시간 비교 */
export async function passwordMatches(input: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(input)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}
