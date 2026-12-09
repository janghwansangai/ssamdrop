const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** 추측하기 어려운 영문 소문자+숫자 ID */
export function randomId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export const ROOM_ID = /^[a-z0-9]{10}$/;
export const FILE_ID = /^[a-z0-9]{16}$/;
export const ITEM_ID = /^[a-z0-9]{12}$/;
export const SUB_ID = /^[a-z0-9]{12}$/;
/** 브라우저마다 만드는 연수생 ID */
export const CLIENT_ID = /^[a-z0-9]{16}$/;

/**
 * R2 안의 파일 위치 — 파일명은 서버가 만든 ID만 사용.
 * 연수생이 올린 파일은 그 연수생 칸(u/연수생ID/)에 따로 둠.
 */
export function fileKey(roomId: string, fileId: string, owner?: string): string {
  return owner ? `r/${roomId}/u/${owner}/${fileId}` : `r/${roomId}/${fileId}`;
}

/** 줄바꿈·탭만 남기고 제어 문자 제거 */
export function cleanMultiline(s: string): string {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n');
}

/** 한 줄 문자열: 제어 문자 제거, 공백 정리 */
export function cleanLine(s: string): string {
  return s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function decodeName(raw: string | undefined): string {
  if (!raw) return 'file';
  try {
    return decodeURIComponent(raw);
  } catch {
    return 'file';
  }
}
