import { downloadZip } from 'client-zip';
import type { Item, Notice, Submission } from '../../shared/types';
import { fileUrl } from './api';
import { formatBytes } from './format';
import {
  chooseTarget,
  foldersOf,
  listCsv,
  notesOf,
  safeName,
  stamp,
  uniqueIn,
  type ZipProgress,
  type ZipResult,
} from './zip';

// 📦 연수방 내용 통째로 받기 (ZIP 하나)
//  - 자료/ : 보낸 파일·사진·동영상
//  - 연수 자료.html : 인터넷 없이 여는 타임라인 사본 (글·프롬프트, 누르면 열리는 링크, 사진, 파일 연결, 안내판)
//  - 글·링크 모음.txt : 메모장·한글에 붙여 넣기 좋은 글만
//  - (강사가 고르면) 제출물/ : 사람별 폴더 + 제출 목록.csv
// 브라우저가 파일을 하나씩 받아 바로 묶음 → 서버에 묶는 일을 시키지 않아 무료 한도 영향이 거의 없음.

const KIND: Record<Item['kind'], string> = {
  text: '글',
  link: '링크',
  image: '사진',
  video: '동영상',
  file: '파일',
  divider: '구분선',
};

const URL_RE = /https?:\/\/[^\s<>"']+/g;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** 글 속 주소를 누를 수 있는 링크로 (나머지는 모두 글자 그대로) */
function linkify(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,)\]]+$/, '');
    const at = m.index ?? 0;
    out += esc(text.slice(last, at));
    out += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
    last = at + url.length;
  }
  return out + esc(text.slice(last));
}

/** 압축 파일 안의 상대 주소 (폴더/이름 — 한글·띄어쓰기도 열리게) */
const rel = (path: string) => path.split('/').map(encodeURIComponent).join('/');

function dayOf(ms: number): string {
  return new Date(ms).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
}

function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
}

/** 연수 자료.html */
function pageOf(roomName: string, items: Item[], notice: Notice | null, paths: Map<string, string>): string {
  const parts: string[] = [];
  let day = '';
  for (const item of items) {
    const d = dayOf(item.createdAt);
    if (d !== day) {
      day = d;
      parts.push(`<p class="day">${esc(d)}</p>`);
    }
    if (item.kind === 'divider') {
      parts.push(`<h2 class="divider">${esc(item.title ?? '')}</h2>`);
      continue;
    }
    const tone = item.kind === 'text' ? 'text' : item.kind === 'link' ? 'link' : 'file';
    const flags = [
      `<span class="tag">${KIND[item.kind]}</span>`,
      item.pinned ? '<span class="flag">📌 고정</span>' : '',
      item.from ? `<span class="flag from">${esc(item.from)}님이 보냄</span>` : '',
      `<time>${esc(timeOf(item.createdAt))}</time>`,
    ].join('');
    let body = '';
    const path = item.file ? paths.get(item.id) : undefined;
    switch (item.kind) {
      case 'text':
        body = `<div class="text">${linkify(item.text ?? '')}</div>`;
        break;
      case 'link':
        body = `<a class="link" href="${esc(item.url ?? '')}" target="_blank" rel="noopener noreferrer"><b>${esc(
          item.title ?? item.url ?? '',
        )}</b><span>${esc(item.url ?? '')}</span></a>`;
        break;
      case 'image':
        body = path
          ? `<a href="${rel(path)}"><img src="${rel(path)}" alt="${esc(item.file?.name ?? '')}" loading="lazy"></a>`
          : '';
        break;
      case 'video':
        body = path ? `<video src="${rel(path)}" controls preload="metadata"></video>` : '';
        break;
      case 'file':
        body = path
          ? `<a class="file" href="${rel(path)}">📄 ${esc(item.file?.name ?? '')} <small>${esc(
              formatBytes(item.file?.size ?? 0),
            )}</small></a>`
          : `<p class="missing">${esc(item.file?.name ?? '파일')} (받지 못함)</p>`;
        break;
    }
    if (item.kind !== 'text' && item.text) body += `<div class="caption">${linkify(item.text)}</div>`;
    if ((item.kind === 'image' || item.kind === 'video') && !path) {
      body += `<p class="missing">${esc(item.file?.name ?? '파일')} (받지 못함)</p>`;
    }
    parts.push(`<article class="card ${tone}"><div class="flags">${flags}</div>${body}</article>`);
  }
  const board = notice
    ? `<section class="notice"><b>📢 안내</b><div class="text">${linkify(notice.text)}</div></section>`
    : '';
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src * data:; media-src *">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(roomName)} · 연수 자료</title>
<style>
:root{--bg:#f3f4f8;--card:#fff;--text:#111827;--muted:#6b7280;--border:#e4e7ee;--t:#7c3aed;--tw:#f3eeff;--l:#2563eb;--lw:#e9f0ff;--f:#0d9488;--fw:#e0f5f1}
@media (prefers-color-scheme:dark){:root{--bg:#0e1016;--card:#171a23;--text:#e9ebf1;--muted:#9aa1b3;--border:#272c3b;--t:#a78bfa;--tw:rgb(167 139 250/.14);--l:#60a5fa;--lw:rgb(96 165 250/.14);--f:#2dd4bf;--fw:rgb(45 212 191/.13)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.65 'Pretendard Variable',Pretendard,-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 16px 60px;display:grid;gap:12px}
header h1{margin:0;font-size:22px}header p{margin:4px 0 8px;color:var(--muted);font-size:13px}
.day{justify-self:center;margin:8px 0 0;padding:2px 12px;border-radius:999px;background:var(--border);color:var(--muted);font-size:12px;font-weight:700}
.divider{margin:14px 0 0;font-size:16px;border-bottom:1px solid var(--border);padding-bottom:4px}
.card{--k:var(--t);--kw:var(--tw);padding:12px 16px 12px 19px;border:1px solid var(--border);border-radius:16px;background:var(--card);box-shadow:inset 4px 0 0 var(--k)}
.card.link{--k:var(--l);--kw:var(--lw)}.card.file{--k:var(--f);--kw:var(--fw)}
.flags{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:6px;font-size:12px}
.tag,.flag{padding:1px 9px;border-radius:999px;background:var(--kw);color:var(--k);font-weight:750}.flag.from{background:#fff0e5;color:#c2410c}
time{margin-left:auto;color:var(--muted)}
.text,.caption{white-space:pre-wrap;word-break:break-word}.caption{margin-top:6px;color:var(--muted)}
a{color:var(--l)}.link{display:grid;padding:10px 12px;border:1px solid var(--border);border-radius:12px;text-decoration:none}.link span{color:var(--muted);font-size:13px;word-break:break-all}
.file{font-weight:700}.file small{color:var(--muted);font-weight:400}
img,video{display:block;max-width:100%;border-radius:12px}
.notice{padding:12px 16px;border:1px solid #f5d49c;border-radius:16px;background:#fff6e5;color:#7c4a03}.notice .text{margin-top:4px}
.missing{color:var(--muted);font-size:13px}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:12px}
</style>
</head>
<body>
<main>
<header><h1>${esc(roomName)}</h1><p>쌤드롭에서 받은 연수 자료 · ${esc(stamp(Date.now()))} 저장 · 자료 ${items.filter((i) => i.kind !== 'divider').length}개</p></header>
${board}
${parts.join('\n')}
<footer>파일은 이 파일 옆 ‘자료’ 폴더에 있어요. ZIP을 푼 뒤에 열어야 사진·파일이 보여요.</footer>
</main>
</body>
</html>
`;
}

/** 글·링크만 모은 글 (메모장·한글에 붙여 넣기) — 복사 버튼에서도 씀 */
export function textDigest(roomName: string, items: Item[], notice: Notice | null): string {
  const lines: string[] = [`${roomName} · 연수 자료 (${stamp(Date.now())})`, ''];
  if (notice) lines.push('[안내]', notice.text, '');
  for (const item of items) {
    switch (item.kind) {
      case 'divider':
        lines.push(`■ ${item.title ?? ''}`, '');
        break;
      case 'text':
        lines.push(`[${stamp(item.createdAt).slice(11)}] ${item.from ? `${item.from}님 · ` : ''}글`, item.text ?? '', '');
        break;
      case 'link':
        lines.push(`[${stamp(item.createdAt).slice(11)}] 링크 · ${item.title ?? ''}`.trimEnd(), item.url ?? '');
        if (item.text) lines.push(item.text);
        lines.push('');
        break;
      default:
        if (item.file) {
          lines.push(`[${stamp(item.createdAt).slice(11)}] ${KIND[item.kind]} · ${item.file.name}`);
          if (item.text) lines.push(item.text);
          lines.push('');
        }
    }
  }
  return lines.join('\n').trim() + '\n';
}

export function roomZipName(roomName: string): string {
  return `${safeName(roomName, '연수방')} 자료 (${stamp(Date.now()).slice(0, 10)}).zip`;
}

export async function saveRoomZip({
  roomId,
  roomName,
  items,
  notice,
  subs,
  signal,
  onProgress,
}: {
  roomId: string;
  roomName: string;
  /** 보낸 자료 (보낼 준비 제외), 보이는 순서대로 */
  items: Item[];
  notice: Notice | null;
  /** 강사가 '제출물도 넣기'를 고른 경우 */
  subs?: Submission[];
  signal: AbortSignal;
  onProgress: (p: ZipProgress) => void;
}): Promise<ZipResult> {
  const target = await chooseTarget(roomZipName(roomName));
  if (!target) return { status: 'cancelled' };

  // 자료 파일 이름 정하기 (같은 이름은 '이름 (2)')
  const used = new Set<string>();
  const paths = new Map<string, string>();
  const withFile = items.filter((i) => i.file && (i.kind === 'file' || i.kind === 'image' || i.kind === 'video'));
  for (const item of withFile) paths.set(item.id, `자료/${uniqueIn(used, safeName(item.file!.name, '파일'))}`);
  const subFiles = (subs ?? []).filter((s) => s.file && s.kind !== 'text' && s.kind !== 'link');

  const progress: ZipProgress = {
    files: 0,
    totalFiles: withFile.length + subFiles.length,
    bytes: 0,
    totalBytes: [...withFile.map((i) => i.file!.size), ...subFiles.map((s) => s.file!.size)].reduce((a, b) => a + b, 0),
  };
  onProgress({ ...progress });
  let failed = 0;
  const failedIds = new Set<string>();

  const fetchCounted = async (url: string) => {
    const res = await fetch(url, { signal, credentials: 'same-origin' });
    if (!res.ok || !res.body) return null;
    return res.body.pipeThrough(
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
  };

  async function* entries() {
    const now = new Date();
    for (const item of withFile) {
      const body = await fetchCounted(fileUrl(roomId, item.file!, true));
      if (!body) {
        failed++;
        failedIds.add(item.id);
        progress.files++;
        onProgress({ ...progress });
        continue;
      }
      yield { name: paths.get(item.id)!, lastModified: new Date(item.createdAt), input: body };
    }
    // 받지 못한 파일은 페이지에서 '받지 못함'으로
    for (const id of failedIds) paths.delete(id);
    yield { name: '연수 자료.html', lastModified: now, input: pageOf(roomName, items, notice, paths) };
    yield { name: '글·링크 모음.txt', lastModified: now, input: `﻿${textDigest(roomName, items, notice).replace(/\n/g, '\r\n')}` };

    if (subs && subs.length > 0) {
      const folders = foldersOf(subs);
      yield { name: '제출물/제출 목록.csv', lastModified: now, input: listCsv(folders) };
      for (const folder of folders) {
        const inFolder = new Set<string>();
        const notes = notesOf(folder.subs);
        if (notes) {
          inFolder.add('보낸 글·링크.txt');
          yield { name: `제출물/${folder.name}/보낸 글·링크.txt`, lastModified: now, input: notes };
        }
        for (const sub of folder.subs) {
          const file = sub.file;
          if (!file || sub.kind === 'text' || sub.kind === 'link') continue;
          const body = await fetchCounted(fileUrl(roomId, file, true));
          if (!body) {
            failed++;
            progress.files++;
            onProgress({ ...progress });
            continue;
          }
          yield {
            name: `제출물/${folder.name}/${uniqueIn(inFolder, safeName(file.name, '파일'))}`,
            lastModified: new Date(sub.createdAt),
            input: body,
          };
        }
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
