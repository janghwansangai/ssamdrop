import { Download, ExternalLink, Lock, Paperclip, SendHorizontal, Trash2, Upload, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MAX_TEXT, SUB_MAX_FILE } from '../../shared/limits';
import type { NewSubmissionInput, Submission } from '../../shared/types';
import { SubKindIcon, SubStatus, subLabel } from '../components/subs';
import { useToast } from '../components/Toaster';
import { UploadList } from '../components/UploadList';
import { ConfirmButton } from '../components/ui';
import { api, errorMessage, fileUrl, isUnauthorized } from '../lib/api';
import { cls, formatTime } from '../lib/format';
import { useDockHeight } from '../lib/useDockHeight';
import { useViewWindow } from '../lib/view';
import { renamePasted, type UploadedInput, useUploads, useWindowFileDrop } from '../lib/useUploads';

// 연수생 화면 아래: 강사님께만 보내기 (텍스트·링크·파일) + 내가 보낸 것

const URL_ONLY = /^https?:\/\/\S+$/i;

export function SendDock({
  roomId,
  subs,
  onSent,
  onRemoved,
  onAuthLost,
}: {
  roomId: string;
  subs: Submission[];
  onSent: (sub: Submission) => void;
  onRemoved: (id: string) => void;
  onAuthLost: () => void;
}) {
  const toast = useToast();
  const dock = useRef<HTMLDivElement>(null);
  useDockHeight(dock);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [showMine, setShowMine] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const fail = useCallback(
    (e: unknown) => {
      if (isUnauthorized(e)) onAuthLost();
      else toast(errorMessage(e), 'error');
    },
    [onAuthLost, toast],
  );

  const submit = useCallback(
    async (input: NewSubmissionInput) => {
      const { sub } = await api<{ sub: Submission }>(`/api/rooms/${roomId}/subs`, { method: 'POST', body: input });
      onSent(sub);
    },
    [roomId, onSent],
  );

  // 파일을 여러 개 한꺼번에 보내면 알림은 한 번만
  const sentCount = useRef(0);
  const sentTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(sentTimer.current), []);
  const announce = useCallback(() => {
    sentCount.current++;
    window.clearTimeout(sentTimer.current);
    sentTimer.current = window.setTimeout(() => {
      const n = sentCount.current;
      sentCount.current = 0;
      toast(n > 1 ? `${n}개를 강사님께 보냈어요.` : '강사님께 보냈어요.', 'success');
    }, 600);
  }, [toast]);

  const createFromUpload = useCallback(
    async (input: UploadedInput) => {
      await submit(input);
      announce();
    },
    [submit, announce],
  );

  const uploads = useUploads({
    apiBase: `/api/rooms/${roomId}/sub`,
    create: createFromUpload,
    onAuthLost,
    maxFileSize: SUB_MAX_FILE,
    tooLargeMessage: '파일 하나에 100MB까지 보낼 수 있어요.',
  });
  const { add: addFiles } = uploads;
  const dragging = useWindowFileDrop((files) => addFiles(files));

  // 입력한 줄 수에 맞춰 입력창 높이 조절
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const canSend = text.trim().length > 0;

  const sendText = async () => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    try {
      await submit(URL_ONLY.test(value) ? { kind: 'link', url: value } : { kind: 'text', text: value });
      setText('');
      announce();
    } catch (e) {
      fail(e);
    } finally {
      setSending(false);
      area.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 입력 중(조합 중) Enter는 무시해야 마지막 글자가 두 번 보내지지 않음
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendText();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.length > 0) {
      e.preventDefault();
      addFiles(renamePasted(files));
    }
  };

  const removeSub = useCallback(
    async (sub: Submission) => {
      try {
        await api(`/api/rooms/${roomId}/subs/${sub.id}`, { method: 'DELETE' });
        onRemoved(sub.id);
      } catch (e) {
        fail(e);
      }
    },
    [roomId, onRemoved, fail],
  );

  const readCount = useMemo(() => subs.filter((s) => s.read || s.sharedItemId).length, [subs]);

  return (
    <>
      <div className="dock trainee-dock" ref={dock}>
        <div className="dock-inner">
          {showMine && (
            <MySubs subs={subs} roomId={roomId} onClose={() => setShowMine(false)} onDelete={removeSub} />
          )}
          <UploadList entries={uploads.entries} onCancel={uploads.cancel} onRetry={uploads.retry} />
          {subs.length > 0 && !showMine && (
            <div className="mine-row">
              <button type="button" className="mine-pill" onClick={() => setShowMine(true)}>
                내가 보낸 것 <b>{subs.length}</b>
                {readCount > 0 && <span className="mine-read">· 확인 {readCount}</span>}
              </button>
            </div>
          )}
          <div className="composer composer-mini">
            <div className="composer-box">
              <button
                type="button"
                className="icon-btn"
                title="파일 보내기 (100MB까지)"
                aria-label="파일 보내기"
                onClick={() => picker.current?.click()}
              >
                <Paperclip size={19} />
              </button>
              <textarea
                ref={area}
                rows={1}
                value={text}
                maxLength={MAX_TEXT}
                placeholder="강사님께만 보내기"
                aria-label="강사님께만 보내기 (다른 연수생에게는 보이지 않아요)"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
              />
              <button
                type="button"
                className="btn btn-primary send-btn"
                disabled={!canSend || sending}
                onClick={() => void sendText()}
                aria-label="강사님께 보내기"
                title="강사님께 보내기"
              >
                <SendHorizontal size={18} />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  if (files.length > 0) addFiles(files);
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-box">
            <Upload size={34} />
            <b>여기에 놓으면 강사님께 보내요</b>
            <span>강사님만 볼 수 있어요 · 파일 하나에 100MB까지</span>
          </div>
        </div>
      )}
    </>
  );
}

function MySubs({
  subs,
  roomId,
  onClose,
  onDelete,
}: {
  subs: Submission[];
  roomId: string;
  onClose: () => void;
  onDelete: (sub: Submission) => void;
}) {
  const newestFirst = useMemo(() => [...subs].reverse(), [subs]);
  const win = useViewWindow();

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [onClose, win]);

  useEffect(() => {
    if (subs.length === 0) onClose();
  }, [subs.length, onClose]);

  return (
    <section className="mine" aria-label="내가 보낸 것">
      <div className="mine-head">
        <b>내가 보낸 것 {subs.length}</b>
        <span className="mine-note">
          <Lock size={12} />
          강사님과 나만 볼 수 있어요
        </span>
        <button type="button" className="icon-btn sm" aria-label="닫기" title="닫기" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <ul className="mine-list">
        {newestFirst.map((sub) => (
          <li key={sub.id} className="mine-item">
            <span className="mine-icon">
              <SubKindIcon kind={sub.kind} />
            </span>
            <MineLabel sub={sub} roomId={roomId} />
            <time className="mine-time" dateTime={new Date(sub.createdAt).toISOString()}>
              {formatTime(sub.createdAt)}
            </time>
            <SubStatus sub={sub} />
            <ConfirmButton
              className="icon-btn sm danger"
              title="지우기"
              confirmLabel="지울까요?"
              onConfirm={() => onDelete(sub)}
            >
              <Trash2 size={15} />
            </ConfirmButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MineLabel({ sub, roomId }: { sub: Submission; roomId: string }) {
  const label = subLabel(sub);
  if (sub.kind === 'link' && sub.url) {
    return (
      <a className="mine-label is-link" href={sub.url} target="_blank" rel="noopener noreferrer" title={sub.url}>
        {label}
        <ExternalLink size={12} />
      </a>
    );
  }
  if (sub.file) {
    return (
      <a
        className={cls('mine-label', 'is-link')}
        href={fileUrl(roomId, sub.file, true)}
        download={sub.file.name}
        title={`${sub.file.name} 받기`}
      >
        {label}
        <Download size={12} />
      </a>
    );
  }
  return (
    <span className="mine-label" title={sub.text}>
      {label}
    </span>
  );
}
