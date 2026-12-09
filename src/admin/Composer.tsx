import { Clock, Minus, Paperclip, SendHorizontal } from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { MAX_TEXT } from '../../shared/limits';
import { cls } from '../lib/format';
import { renamePasted } from '../lib/useUploads';

export function Composer({
  queueMode,
  onQueueMode,
  onSendText,
  onSendDivider,
  onFiles,
}: {
  queueMode: boolean;
  onQueueMode: (on: boolean) => void;
  onSendText: (text: string) => Promise<boolean>;
  onSendDivider: (title: string) => Promise<boolean>;
  onFiles: (files: File[]) => void;
}) {
  const [text, setText] = useState('');
  const [dividerMode, setDividerMode] = useState(false);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // 입력한 줄 수에 맞춰 입력창 높이 조절
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const canSend = dividerMode || text.trim().length > 0;

  const submit = async () => {
    if (!canSend || sending) return;
    setSending(true);
    const ok = dividerMode ? await onSendDivider(text) : await onSendText(text);
    setSending(false);
    if (ok) {
      setText('');
      setDividerMode(false);
    }
    area.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 입력 중(조합 중) Enter는 무시해야 마지막 글자가 두 번 보내지지 않음
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
    if (e.key === 'Escape' && dividerMode) setDividerMode(false);
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.length > 0) {
      e.preventDefault();
      onFiles(renamePasted(files));
    }
  };

  return (
    <div className={cls('composer', queueMode && 'is-queue')}>
      <div className="composer-top">
        <div className="seg" role="group" aria-label="보내는 방식">
          <button type="button" aria-pressed={!queueMode} onClick={() => onQueueMode(false)}>
            <SendHorizontal size={14} />
            바로 보내기
          </button>
          <button type="button" aria-pressed={queueMode} onClick={() => onQueueMode(true)}>
            <Clock size={14} />
            보낼 준비
          </button>
        </div>
        <span className="composer-hint">
          {queueMode ? '연수생에게는 아직 안 보여요. 준비함에서 골라 보내요.' : 'Enter 보내기 · Shift+Enter 줄바꿈'}
        </span>
      </div>
      <div className="composer-box">
        <button type="button" className="icon-btn" title="파일 올리기" aria-label="파일 올리기" onClick={() => picker.current?.click()}>
          <Paperclip size={19} />
        </button>
        <button
          type="button"
          className={cls('icon-btn', dividerMode && 'is-on')}
          title="구분선(소제목) 넣기"
          aria-label="구분선 넣기"
          aria-pressed={dividerMode}
          onClick={() => {
            setDividerMode(!dividerMode);
            area.current?.focus();
          }}
        >
          <Minus size={19} />
        </button>
        <textarea
          ref={area}
          rows={1}
          value={text}
          maxLength={MAX_TEXT}
          placeholder={
            dividerMode
              ? '구분선 제목 (예: 2교시 실습) — 비워 두면 선만 들어가요'
              : '텍스트나 링크를 입력하세요'
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button
          type="button"
          className="btn btn-primary send-btn"
          disabled={!canSend || sending}
          onClick={() => void submit()}
          aria-label={queueMode ? '준비함에 넣기' : '보내기'}
        >
          {queueMode ? <Clock size={18} /> : <SendHorizontal size={18} />}
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length > 0) onFiles(files);
          }}
        />
      </div>
    </div>
  );
}
