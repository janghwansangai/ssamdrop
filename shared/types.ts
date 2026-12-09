// 서버(Worker)와 화면(React)이 함께 쓰는 자료 형식

export type ItemKind = 'text' | 'link' | 'divider' | 'file' | 'image' | 'video';

export interface FileRef {
  id: string;
  name: string;
  size: number;
  type: string;
  /** 연수생이 올린 파일이면 그 연수생 ID — 강사와 올린 본인만 받을 수 있음 */
  owner?: string;
}

export interface Item {
  id: string;
  kind: ItemKind;
  /** 텍스트 본문, 또는 링크·파일에 붙인 설명 */
  text?: string;
  /** 링크 주소 */
  url?: string;
  /** 링크 제목 또는 구분선 제목 */
  title?: string;
  /** 파일·이미지·영상 원본 */
  file?: FileRef;
  /** 이미지 미리보기본(가벼운 WebP) */
  preview?: FileRef;
  width?: number;
  height?: number;
  /** 연수생 제출물을 공유한 자료면 보낸 사람 닉네임 */
  from?: string;
  /** 위에 고정 */
  pinned: boolean;
  /** 강사만 보는 '보낼 준비' 상태 */
  hidden: boolean;
  pos: number;
  createdAt: number;
  updatedAt: number;
}

export interface NewItemInput {
  kind: ItemKind;
  text?: string;
  url?: string;
  title?: string;
  fileId?: string;
  previewId?: string;
  width?: number;
  height?: number;
  /** true면 바로 보내지 않고 '보낼 준비'에 넣어 둠 */
  hidden?: boolean;
}

/** 자료 고치기 (보내는 값만 바뀜) */
export interface ItemPatch {
  pinned?: boolean;
  hidden?: boolean;
  /** 텍스트 본문 또는 설명 ('' = 설명 지우기) */
  text?: string;
  /** 링크 제목 또는 구분선 제목 ('' = 지우기) */
  title?: string;
  /** 순서 바꾸기: 한 칸 위·아래, 맨 위·맨 아래 */
  move?: 'up' | 'down' | 'top' | 'bottom';
  /** 끌어 놓기: 이 자료(id) 바로 위로 옮기기 (같은 목록 안에서만) */
  before?: string;
}

/** 연수생이 강사에게 보낸 것 (강사와 보낸 본인만 봄) */
export type SubmissionKind = 'text' | 'link' | 'file' | 'image' | 'video';

export interface Submission {
  id: string;
  clientId: string;
  nickname: string;
  kind: SubmissionKind;
  text?: string;
  url?: string;
  file?: FileRef;
  preview?: FileRef;
  width?: number;
  height?: number;
  /** 강사가 확인했는지 */
  read: boolean;
  /** 강사가 모두에게 공유해서 만든 자료 ID */
  sharedItemId?: string;
  createdAt: number;
}

export interface NewSubmissionInput {
  kind: SubmissionKind;
  text?: string;
  url?: string;
  fileId?: string;
  previewId?: string;
  width?: number;
  height?: number;
}

export interface RoomInfo {
  id: string;
  name: string;
  /** 입장코드 (보관한 연수방이면 보관하기 전에 쓰던 코드) */
  code: string;
  createdAt: number;
  /** 보관한 때 — 보관하면 입장코드가 풀리고 연수생은 자료를 보기만 함 */
  archivedAt?: number;
  /** 연수생 '나란히 열기'의 기본 실습 사이트 */
  practiceUrl?: string;
  /** 이 연수방 파일이 쓰는 저장 공간 (연수방 목록에서만) */
  bytes?: number;
}

/** 안내판: 연수방마다 하나. 강사가 고치면 모든 화면에 바로 바뀜 */
export interface Notice {
  text: string;
  updatedAt: number;
}

/** 연수생 화면에 알려 주는 연수방 정보 */
export interface RoomPublic {
  id: string;
  name: string;
  practiceUrl?: string;
  /** 보관한 연수방: 자료 보기·받기만 */
  archived?: boolean;
}

/** 연수방 복제 계획: 복사할 수 있는 자료 (순서대로) */
export interface CopyPlanItem {
  id: string;
  kind: ItemKind;
  /** 복사할 파일 크기 (원본 + 미리보기) */
  bytes: number;
  /** 연수생 제출물을 공유한 자료 (보낸 사람 이름이 붙어 있음) */
  shared: boolean;
}

export interface CopyPlan {
  items: CopyPlanItem[];
  usage: StorageUsage;
}

export interface Member {
  clientId: string;
  nickname: string;
  since: number;
}

export type Role = 'admin' | 'trainee';

/** 실시간 연결로 서버가 보내는 소식 */
export type ServerEvent =
  | { t: 'hello'; role: Role; online: number; members?: Member[]; room?: RoomPublic; notice?: Notice }
  /** 접속 직후 자료 목록 (여러 번 나눠 올 수 있음, 마지막이 done: true) */
  | { t: 'items'; items: Item[]; done: boolean }
  | { t: 'item:add'; item: Item }
  | { t: 'item:update'; item: Item }
  | { t: 'item:remove'; id: string }
  /** 접속 직후 제출 목록 — 강사는 전부, 연수생은 자기 것만 */
  | { t: 'subs'; subs: Submission[]; done: boolean }
  | { t: 'sub:add'; sub: Submission }
  | { t: 'sub:update'; sub: Submission }
  | { t: 'sub:remove'; id: string }
  /** 강사가 '열기 알림'을 보낸 링크 (연수생에게만) */
  | { t: 'link:push'; item: Item }
  | { t: 'presence'; online: number; members?: Member[] }
  /** 연수방 이름·실습 사이트·보관 여부가 바뀜 */
  | { t: 'room:update'; room: RoomPublic }
  /** 안내판이 바뀜 (null: 내림) */
  | { t: 'notice'; notice: Notice | null }
  | { t: 'room:closed' };

/** 실시간 연결을 서버가 끊을 때 쓰는 코드 */
export const WS_CLOSE = {
  unauthorized: 4401,
  roomClosed: 4404,
} as const;

export interface TraineeMe {
  room: RoomPublic;
  me: { clientId: string; nickname: string };
}

export interface StorageUsage {
  used: number;
  cap: number;
}

export interface AdminOverview {
  rooms: RoomInfo[];
  usage: StorageUsage;
}

export interface UploadStart {
  fileId: string;
  uploadId: string;
  partSize: number;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

/** 연결 점검: 이 접속을 처리한 Cloudflare 데이터센터 */
export interface CheckInfo {
  colo: string;
  country: string;
}

/** 쌤드롭 서버 확인 (/api/hello) — 사이드바 프로그램이 연결하기 전에 쌤드롭 서버가 맞는지 봄 */
export interface Hello {
  app: 'ssamdrop';
  version: string;
  /** 선생님이 ⚙ 서버 설정에 넣은 짧은 주소 (없으면 화면에 이 서버 주소를 그대로 보여 줌) */
  shortUrl?: string;
}

/** ⚙ 서버 설정 (강사만) */
export interface ServerSettings {
  shortUrl?: string;
  /** 이 서버에 올라가 있는 쌤드롭 버전 */
  version: string;
  /** 공용 배포 창구의 최신 버전 (알 수 없으면 없음) */
  latest?: string;
}

/** 사이드바 설치 파일 하나 */
export interface DistFile {
  file: string;
  size: number;
  /** 받는 주소 (공용 배포 창구) */
  url: string;
}

/** 공용 배포 창구의 새 버전 정보 (/api/dist — 서버가 대신 받아 옴) */
export interface DistLatest {
  version: string;
  windows?: DistFile;
  mac?: DistFile;
}

export interface ApiErrorBody {
  error: string;
  message: string;
}
