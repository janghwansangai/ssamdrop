import { Check, ChevronDown, ChevronUp, Megaphone, Pencil } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { MAX_NOTICE } from '../../shared/limits';
import type { Notice } from '../../shared/types';
import { api, errorMessage, isUnauthorized } from '../lib/api';
import { cls } from '../lib/format';
import { RichText } from './RichText';
import { ConfirmButton } from './ui';

// 📢 안내판: 연수방마다 하나. 화면 위쪽에 고정되고, 강사가 고치는 대로 모든 화면에 바로 바뀜.

/** 내용이 바뀐 직후 잠깐 강조 (처음 들어올 때는 강조하지 않음) */
function useFresh(updatedAt: number | undefined): boolean {
  const [fresh, setFresh] = useState(false);
  const first = useRef(updatedAt);
  useEffect(() => {
    if (updatedAt === undefined || updatedAt === first.current) return;
    first.current = updatedAt;
    setFresh(true);
    const t = window.setTimeout(() => setFresh(false), 6000);
    return () => window.clearTimeout(t);
  }, [updatedAt]);
  return fresh;
}

function Board({
  notice,
  open,
  onToggle,
  tools,
}: {
  notice: Notice;
  open: boolean;
  onToggle: () => void;
  tools?: ReactNode;
}) {
  const fresh = useFresh(notice.updatedAt);
  return (
    <section className={cls('nb', fresh && 'is-fresh', !open && 'is-closed')} aria-label="안내판">
      <div className="nb-head">
        <span className="nb-label">
          <Megaphone size={14} />
          안내
        </span>
        {fresh && <span className="nb-fresh">방금 바뀜</span>}
        {!open && <span className="nb-peek">{notice.text.split('\n')[0]}</span>}
        <span className="nb-tools">
          {tools}
          <button
            type="button"
            className="nb-icon"
            aria-expanded={open}
            aria-label={open ? '안내판 접기' : '안내판 펼치기'}
            title={open ? '접기' : '펼치기'}
            onClick={onToggle}
          >
            {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
        </span>
      </div>
      {open && (
        <div className="nb-text" aria-live="polite">
          <RichText text={notice.text} />
        </div>
      )}
    </section>
  );
}

/** 연수생 화면: 보기만 (내용이 바뀌면 접어 두었어도 다시 펼침) */
export function NoticeBoard({ notice }: { notice: Notice | null }) {
  const [open, setOpen] = useState(true);
  const at = notice?.updatedAt;
  useEffect(() => {
    if (at !== undefined) setOpen(true);
  }, [at]);
  if (!notice) return null;
  return <Board notice={notice} open={open} onToggle={() => setOpen(!open)} />;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * 강사 화면: 연수생과 같은 모양으로 보이고, [고치기]를 누르면 그 자리에서 고침.
 * 쓰다가 잠깐 멈추면(0.7초) 저장 → 연수생 화면에 바로 반영.
 */
export function NoticeEditor({
  roomId,
  notice,
  editing,
  onEditing,
  onSaved,
  onAuthLost,
}: {
  roomId: string;
  notice: Notice | null;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  onSaved: (notice: Notice | null) => void;
  onAuthLost: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState(notice?.text ?? '');
  const [state, setState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef(0);
  const seq = useRef(0);
  const saved = useRef(notice?.text ?? '');
  const area = useRef<HTMLTextAreaElement>(null);

  // 고치기 시작할 때 지금 내용으로
  useEffect(() => {
    if (!editing) return;
    setDraft(notice?.text ?? '');
    saved.current = notice?.text ?? '';
    setState('idle');
    setError(null);
    window.setTimeout(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
    // 고치는 동안에는 내 글이 기준 (다른 곳에서 바뀐 내용으로 덮어쓰지 않음)
  }, [editing]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const save = async (text: string): Promise<boolean> => {
    window.clearTimeout(timer.current);
    const value = text.trim();
    if (value === saved.current.trim()) {
      setState(value ? 'saved' : 'idle');
      return true;
    }
    const mine = ++seq.current;
    setState('saving');
    try {
      const res = await api<{ notice: Notice | null }>(`/api/admin/rooms/${roomId}/notice`, {
        method: 'PUT',
        body: { text: value },
      });
      if (mine !== seq.current) return true;
      saved.current = value;
      onSaved(res.notice);
      setState('saved');
      setError(null);
      return true;
    } catch (e) {
      if (isUnauthorized(e)) {
        onAuthLost();
        return false;
      }
      if (mine === seq.current) {
        setState('error');
        setError(errorMessage(e));
      }
      return false;
    }
  };

  const change = (text: string) => {
    setDraft(text);
    window.clearTimeout(timer.current);
    // 다 지운 상태는 바로 내리지 않음 (새로 쓰는 중일 수 있어서) — [완료]나 [내리기]로
    if (!text.trim()) {
      setState('idle');
      return;
    }
    setState('saving');
    timer.current = window.setTimeout(() => void save(text), 700);
  };

  const finish = async () => {
    if (await save(draft)) onEditing(false);
  };

  const takeDown = async () => {
    setDraft('');
    if (await save('')) onEditing(false);
  };

  if (!editing) {
    if (!notice) return null;
    return (
      <Board
        notice={notice}
        open={open}
        onToggle={() => setOpen(!open)}
        tools={
          <button type="button" className="nb-edit" onClick={() => onEditing(true)} title="안내판 고치기">
            <Pencil size={13} />
            고치기
          </button>
        }
      />
    );
  }

  const left = MAX_NOTICE - draft.length;
  return (
    <section className="nb is-editing" aria-label="안내판 고치기">
      <div className="nb-head">
        <span className="nb-label">
          <Megaphone size={14} />
          안내판
        </span>
        <span className={cls('nb-status', `is-${state}`)} role="status">
          {state === 'saving'
            ? '반영하는 중…'
            : state === 'saved'
              ? '연수생 화면에 반영됨'
              : state === 'error'
                ? '반영하지 못했어요'
                : notice
                  ? '쓰다가 멈추면 바로 반영돼요'
                  : '쓰다가 멈추면 연수생 화면 위쪽에 바로 떠요'}
        </span>
      </div>
      <textarea
        ref={area}
        className="nb-input"
        value={draft}
        maxLength={MAX_NOTICE}
        rows={Math.min(8, Math.max(2, draft.split('\n').length))}
        placeholder={'예) 지금 할 일\n1. 왼쪽 ChatGPT에 프롬프트 붙여넣기\n2. 결과를 강사님께 보내기'}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') void finish();
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void finish();
          }
        }}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="nb-actions">
        {left < 200 && <span className="nb-count">{left}자 남음</span>}
        {notice && (
          <ConfirmButton className="btn btn-sm btn-ghost" confirmLabel="정말 내릴까요?" onConfirm={() => void takeDown()}>
            안내판 내리기
          </ConfirmButton>
        )}
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void finish()}>
          <Check size={14} />
          완료
        </button>
      </div>
    </section>
  );
}
