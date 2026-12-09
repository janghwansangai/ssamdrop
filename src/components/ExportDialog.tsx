import { FileText, FolderArchive, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Item, Notice, Submission } from '../../shared/types';
import { formatBytes } from '../lib/format';
import { saveRoomZip, textDigest } from '../lib/roomExport';
import type { ZipProgress } from '../lib/zip';
import { useToast } from './Toaster';
import { CopyButton } from './ui';

// 📦 연수방 내용 내려받기: ZIP(파일 + 인터넷 없이 여는 '연수 자료.html') 또는 글·링크만 복사

export default function ExportDialog({
  roomId,
  roomName,
  items,
  notice,
  subs,
  onClose,
}: {
  roomId: string;
  roomName: string;
  /** 보낸 자료 (보낼 준비 제외) */
  items: Item[];
  notice: Notice | null;
  /** 강사만: 제출물도 넣을 수 있음 */
  subs?: Submission[];
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [withSubs, setWithSubs] = useState(false);
  const [progress, setProgress] = useState<ZipProgress | null>(null);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    return () => ctl.current?.abort();
  }, []);

  const files = useMemo(
    () => items.filter((i) => i.file && (i.kind === 'file' || i.kind === 'image' || i.kind === 'video')),
    [items],
  );
  const bytes = files.reduce((n, i) => n + (i.file?.size ?? 0), 0);
  const subBytes = (subs ?? []).reduce((n, s) => n + (s.kind !== 'text' && s.kind !== 'link' ? (s.file?.size ?? 0) : 0), 0);
  const digest = useMemo(() => textDigest(roomName, items, notice), [roomName, items, notice]);
  const count = items.filter((i) => i.kind !== 'divider').length;

  const start = async () => {
    const c = new AbortController();
    ctl.current = c;
    let latest: ZipProgress | null = null;
    let frame = 0;
    setProgress({ files: 0, totalFiles: 0, bytes: 0, totalBytes: 0 });
    try {
      const result = await saveRoomZip({
        roomId,
        roomName,
        items,
        notice,
        subs: withSubs ? subs : undefined,
        signal: c.signal,
        onProgress: (p) => {
          latest = p;
          if (!frame) {
            frame = window.requestAnimationFrame(() => {
              frame = 0;
              setProgress(latest);
            });
          }
        },
      });
      if (result.status === 'saved') {
        toast(
          result.failed > 0
            ? `ZIP을 저장했어요. 그 사이 지워진 파일 ${result.failed}개는 빠졌어요.`
            : 'ZIP을 저장했어요. 압축을 푼 뒤 ‘연수 자료.html’을 열어 보세요.',
          'success',
        );
        dialog.current?.close();
      } else if (c.signal.aborted) {
        toast('내려받기를 취소했어요.');
      }
    } catch {
      toast('ZIP을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', 'error');
    } finally {
      window.cancelAnimationFrame(frame);
      ctl.current = null;
      setProgress(null);
    }
  };

  const pct = progress
    ? progress.totalBytes
      ? Math.round((progress.bytes / progress.totalBytes) * 100)
      : progress.totalFiles
        ? Math.round((progress.files / progress.totalFiles) * 100)
        : 0
    : 0;

  return (
    <dialog ref={dialog} className="dialog export-dialog" onClose={onClose}>
      <div className="export-body">
        <div className="dialog-head">
          <h2>연수방 내용 내려받기</h2>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>

        <section className="export-opt">
          <span className="export-icon" aria-hidden="true">
            <FolderArchive size={20} />
          </span>
          <div className="export-main">
            <b>자료 모두 받기 (ZIP)</b>
            <p>
              자료 {count}개 · 파일 {files.length}개{bytes > 0 && ` (${formatBytes(bytes)})`}
              <br />
              인터넷 없이 여는 <b>연수 자료.html</b>과 <b>글·링크 모음.txt</b>가 함께 들어 있어요.
            </p>
            {subs && subs.length > 0 && (
              <label className="export-check">
                <input type="checkbox" checked={withSubs} disabled={!!progress} onChange={(e) => setWithSubs(e.target.checked)} />
                연수생 제출물도 넣기 ({subs.length}개{subBytes > 0 && ` · ${formatBytes(subBytes)}`}, 사람별 폴더)
              </label>
            )}
            {progress ? (
              <div className="zip-progress" role="status">
                <div className="zip-progress-main">
                  <span>
                    받는 중 · 파일 {progress.files}/{progress.totalFiles}
                    {progress.totalBytes > 0 && ` · ${formatBytes(progress.bytes)} / ${formatBytes(progress.totalBytes)}`}
                  </span>
                  <div className="progress">
                    <span style={{ width: `${Math.min(100, pct)}%` }} />
                  </div>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => ctl.current?.abort()}>
                  취소
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => void start()} disabled={count === 0}>
                <FolderArchive size={16} />
                ZIP으로 받기
              </button>
            )}
          </div>
        </section>

        <section className="export-opt">
          <span className="export-icon is-text" aria-hidden="true">
            <FileText size={20} />
          </span>
          <div className="export-main">
            <b>글·링크만 복사</b>
            <p>파일 없이 글·프롬프트·링크 주소만 모아요. 메모장·한글에 바로 붙여 넣을 수 있어요.</p>
            <CopyButton text={digest} label="모두 복사" className="export-copy" />
          </div>
        </section>
      </div>
    </dialog>
  );
}
