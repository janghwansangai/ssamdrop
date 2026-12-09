// 브라우저에 남겨 두는 작은 설정값 (비밀 정보는 저장하지 않음)

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function randomId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장이 막힌 브라우저(시크릿 창 등)에서는 무시
  }
}

let memoryClientId: string | null = null;

/** 이 브라우저를 구분하는 무작위 ID (같은 사람이 탭을 여러 개 열어도 한 명으로 셈) */
export function getClientId(): string {
  const saved = read('sd.clientId');
  if (saved && /^[a-z0-9]{16}$/.test(saved)) return saved;
  memoryClientId ??= randomId(16);
  write('sd.clientId', memoryClientId);
  return memoryClientId;
}

export function loadNickname(): string {
  return read('sd.nickname') ?? '';
}

export function saveNickname(nickname: string): void {
  write('sd.nickname', nickname);
}

export function loadFlag(key: string): string | null {
  return read(`sd.${key}`);
}

export function saveFlag(key: string, value: string): void {
  write(`sd.${key}`, value);
}
