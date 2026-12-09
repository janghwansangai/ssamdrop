// 서버와 화면이 함께 쓰는 한도 값

/** 큰 파일을 나눠 올리는 조각 크기 (무료 플랜 요청 본문 100MB 제한보다 작게) */
export const PART_SIZE = 20 * 1024 * 1024;
/** 동시에 올리는 조각 수 */
export const UPLOAD_CONCURRENCY = 4;
/** 전체 저장 상한 — R2 무료 10GB보다 낮게 잡아 요금이 나오지 않게 함 */
export const STORAGE_CAP = 9 * 1024 ** 3;

export const MAX_TEXT = 20_000;
/** 안내판 글 길이 */
export const MAX_NOTICE = 2000;
export const MAX_NICKNAME = 20;
export const MAX_ROOM_NAME = 60;
export const MAX_TITLE = 200;
export const MAX_URL = 2048;
export const MAX_FILE_NAME = 200;
export const MAX_ITEMS_PER_ROOM = 2000;

/** 바로 보여줄 수 있는 이미지·영상 형식 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/ogg'];

// ───────── 연수생 → 강사 제출 ─────────

/** 연수생이 보내는 파일 하나의 최대 크기 */
export const SUB_MAX_FILE = 100 * 1024 * 1024;
/** 연수생 한 명이 한 연수방에 보내는 파일 합계 */
export const SUB_MAX_BYTES_PER_TRAINEE = 300 * 1024 * 1024;
/** 한 연수방에 들어오는 제출 파일 합계 (강사 자료 공간을 남겨 두려고) */
export const SUB_MAX_BYTES_PER_ROOM = 3 * 1024 ** 3;
/** 연수생 한 명이 한 연수방에 보낼 수 있는 개수 */
export const SUB_MAX_PER_TRAINEE = 200;
/** 한 연수방에 들어올 수 있는 제출 개수 */
export const SUB_MAX_PER_ROOM = 5000;
/** 1분에 보낼 수 있는 개수 (여러 번 누르기·장난 방지) */
export const SUB_PER_MINUTE = 20;
