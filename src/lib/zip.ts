import { downloadZip } from 'client-zip';
import type { Submission } from '../../shared/types';
import { fileUrl } from './api';

// 제출물 ZIP: 강사 브라우저가 파일을 하나씩 받아 바로 묶음 → 서버 부담·무료 한도 영향 없음.
// Chrome·Edge는 고른 곳에 바로 써서 크기 제한이 없고, 다른 브라우저는 다 묶은 뒤 내려받음.

export interface ZipProgress {
  /** 받은 파일 수 / 전체 파일 수 */
  files: number;
  totalFiles: number;
  bytes: number;
  totalBytes: number;
}

export type ZipResult = { status: 'saved'; failed: number } | { status: 'cancelled' };

const KIND_LABEL: Record<Submission['kind'], string> = {
  text: '글',
  link: '링크',
  image: '사진',
  video: '동영상',
  file: '파일',
};

/** 압축 파일 안에서 쓸 수 없는 글자를 바꿈 */
export function safeName(name: string, fallback: string): string {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  return s || fallback;
}

/** 같은 이름이 있으면 '이름 (2).확장자' */
export function uniqueIn(used: Set<string>, name: string): string {
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!used.has(next.toLowerCase())) {
      used.add(next.toLowerCase());
      return next;
    }
  }
}

export function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 엑셀에서 수식으로 실행되지 않게 (=, +, -, @ 로 시작하는 칸) */
function csvCell(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${v.replace(/"/g, '""')}"`;
}

function contentOf(sub: Submission): string {
  if (sub.kind === 'text') return (sub.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (sub.kind === 'link') return sub.url ?? '';
  return sub.file?.name ?? '';
}

export interface Folder {
  name: string;
  subs: Submission[];
}

/** 사람별 폴더 (닉네임이 같은 다른 사람은 '이름 (2)') */
export function foldersOf(subs: Submission[]): Folder[] {
  const byPerson = new Map<string, Submission[]>();
  for (const s of [...subs].sort((a, b) => a.createdAt - b.createdAt)) {
    const list = byPerson.get(s.clientId) ?? [];
    list.push(s);
    byPerson.set(s.clientId, list);
  }
  const used = new Set<string>();
  return [...byPerson.values()]
    .map((list) => ({ nick: list[list.length - 1]!.nickname, list }))
    .sort((a, b) => a.nick.localeCompare(b.nick, 'ko'))
    .map(({ nick, list }) => ({ name: uniqueIn(used, safeName(nick, '이름 없음')), subs: list }));
}

export function notesOf(subs: Submission[]): string | null {
  const parts = subs
    .filter((s) => s.kind === 'text' || s.kind === 'link')
    .map((s) => {
      const head = `[${stamp(s.createdAt)}] ${KIND_LABEL[s.kind]}`;
      const body = s.kind === 'link' ? [s.url ?? '', s.text ?? ''].filter(Boolean).join('\r\n') : (s.text ?? '');
      return `${head}\r\n${body.replace(/\r?\n/g, '\r\n')}`;
    });
  return parts.length ? `﻿${parts.join('\r\n\r\n----------\r\n\r\n')}\r\n` : null;
}

export function listCsv(folders: Folder[]): string {
  const rows = [['이름', '종류', '내용', '파일 크기(바이트)', '보낸 시각', '모두에게 공유'].map(csvCell).join(',')];
  for (const f of folders) {
    for (const s of f.subs) {
      rows.push(
        [
          s.nickname,
          KIND_LABEL[s.kind],
          contentOf(s),
          s.file ? String(s.file.size) : '',
          stamp(s.createdAt),
          s.sharedItemId ? '예' : '',
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return `﻿${rows.join('\r\n')}\r\n`;
}

export interface SaveTarget {
  write: (body: ReadableStream<Uint8Array>, signal: AbortSignal) => Promise<void>;
}

type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>;

/** 저장할 곳: Chrome·Edge는 먼저 고르게 함 (누른 직후에만 창을 띄울 수 있음) */
export async function chooseTarget(fileName: string): Promise<SaveTarget | null> {
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker && window.isSecureContext) {
    let handle: Awaited<ReturnType<SavePicker>>;
    try {
      handle = await picker({
        suggestedName: fileName,
        types: [{ description: 'ZIP 압축 파일', accept: { 'application/zip': ['.zip'] } }],
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      return blobTarget(fileName);
    }
    return {
      write: async (body, signal) => {
        const writable = await handle.createWritable();
        await body.pipeTo(writable, { signal });
      },
    };
  }
  return blobTarget(fileName);
}

function blobTarget(fileName: string): SaveTarget {
  return {
    write: async (body) => {
      const blob = await new Response(body).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  };
}

export function zipFileName(roomName: string, who?: string): string {
  const day = stamp(Date.now()).slice(0, 10);
  return `${safeName(roomName, '연수방')} 제출물${who ? ` - ${safeName(who, '')}` : ''} (${day}).zip`;
}

export async function saveSubsZip({
  roomId,
  fileName,
  subs,
  signal,
  onProgress,
}: {
  roomId: string;
  fileName: string;
  subs: Submission[];
  signal: AbortSignal;
  onProgress: (p: ZipProgress) => void;
}): Promise<ZipResult> {
  const target = await chooseTarget(fileName);
  if (!target) return { status: 'cancelled' };

  const folders = foldersOf(subs);
  const withFile = subs.filter((s) => s.file && s.kind !== 'text' && s.kind !== 'link');
  const progress: ZipProgress = {
    files: 0,
    totalFiles: withFile.length,
    bytes: 0,
    totalBytes: withFile.reduce((n, s) => n + (s.file?.size ?? 0), 0),
  };
  onProgress({ ...progress });
  let failed = 0;

  async function* entries() {
    yield { name: '제출 목록.csv', lastModified: new Date(), input: listCsv(folders) };
    for (const folder of folders) {
      const used = new Set<string>();
      const notes = notesOf(folder.subs);
      if (notes) {
        used.add('보낸 글·링크.txt');
        yield { name: `${folder.name}/보낸 글·링크.txt`, lastModified: new Date(), input: notes };
      }
      for (const sub of folder.subs) {
        const file = sub.file;
        if (!file || sub.kind === 'text' || sub.kind === 'link') continue;
        const res = await fetch(fileUrl(roomId, file, true), { signal, credentials: 'same-origin' });
        if (!res.ok || !res.body) {
          failed++;
          progress.files++;
          onProgress({ ...progress });
          continue;
        }
        const counted = res.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, ctl) {
              progress.bytes += chunk.byteLength;
              onProgress({ ...progress });
              ctl.enqueue(chunk);
            },
            flush() {
              progress.files++;
              onProgress({ ...progress });
            },
          }),
        );
        yield {
          name: `${folder.name}/${uniqueIn(used, safeName(file.name, '파일'))}`,
          lastModified: new Date(sub.createdAt),
          input: counted,
        };
      }
    }
  }

  const zip = downloadZip(entries());
  if (!zip.body) throw new Error('zip_failed');
  try {
    await target.write(zip.body, signal);
  } catch (e) {
    if (signal.aborted) return { status: 'cancelled' };
    throw e;
  }
  if (signal.aborted) return { status: 'cancelled' };
  return { status: 'saved', failed };
}
