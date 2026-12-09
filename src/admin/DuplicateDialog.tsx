import { CopyPlus, X } from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { MAX_ROOM_NAME } from '../../shared/limits';
import type { CopyPlan, RoomInfo } from '../../shared/types';
import { useToast } from '../components/Toaster';
import { api, errorMessage, isUnauthorized } from '../lib/api';
import { formatBytes } from '../lib/format';

// 연수방 복제: 강사 자료를 새 연수방으로 (파일 포함, 제출함·접속 기록 제외)
// 무료 플랜의 요청당 한도 안에 들도록 20개씩 나눠 복사.

const BATCH = 20;

/** '12월 연수 1기' → '12월 연수 2기', 숫자가 없으면 '(복사본)' */
export function nextRoomName(name: string): string {
  const m = /(\d+)(\s*(?:기|차|반|회차|회|주차|번째|팀))?(\s*)$/.exec(name);
  const out =
    m && m[1]
      ? `${name.slice(0, m.index)}${String(Number(m[1]) + 1).padStart(m[1].length, '0')}${m[2] ?? ''}`
      : `${name} (복사본)`;
  return out.slice(0, MAX_ROOM_NAME);
}

type Phase = 'ready' | 'copying' | 'failed';

export function DuplicateDialog({
  room,
  onClose,
  onDone,
  onAuthLost,
}: {
  room: RoomInfo;
  onClose: () => void;
  onDone: (room: RoomInfo) => void;
  onAuthLost: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [plan, setPlan] = useState<CopyPlan | null>(null);
  const [name, setName] = useState(() => nextRoomName(room.name));
  const [queue, setQueue] = useState(true);
  const [withShared, setWithShared] = useState(false);
  const [phase, setPhase] = useState<Phase>('ready');
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const created = useRef<RoomInfo | null>(null);
  const copied = useRef(0);

  useEffect(() => {
    dialog.current?.showModal();
    api<CopyPlan>(`/api/admin/rooms/${room.id}/copy-plan`)
      .then(setPlan)
      .catch((e: unknown) => (isUnauthorized(e) ? onAuthLost() : setError(errorMessage(e))));
  }, [room.id, onAuthLost]);

  const sharedCount = useMemo(() => plan?.items.filter((i) => i.shared).length ?? 0, [plan]);
  const items = useMemo(() => plan?.items.filter((i) => withShared || !i.shared) ?? [], [plan, withShared]);
  const bytes = useMemo(() => items.reduce((n, i) => n + i.bytes, 0), [items]);
  const free = plan ? Math.max(0, plan.usage.cap - plan.usage.used) : 0;
  const tooBig = !!plan && bytes > free;

  const run = async () => {
    setPhase('copying');
    setError(null);
    try {
      if (!created.current) {
        const res = await api<{ room: RoomInfo }>(`/api/admin/rooms/${room.id}/duplicate`, {
          method: 'POST',
          body: { name: name.trim() },
        });
        created.current = res.room;
      }
      const target = created.current;
      const ids = items.map((i) => i.id);
      let skipped = 0;
      while (copied.current < ids.length) {
        const batch = ids.slice(copied.current, copied.current + BATCH);
        const res = await api<{ added: number; skipped: number }>(`/api/admin/rooms/${target.id}/import`, {
          method: 'POST',
          body: { from: room.id, ids: batch, queue },
        });
        skipped += res.skipped;
        copied.current += batch.length;
        setDone(copied.current);
      }
      toast(
        `‘${target.name}’을 만들었어요 · 입장코드 ${target.code}${skipped > 0 ? ` (그 사이 지워진 자료 ${skipped}개 제외)` : ''}`,
        'success',
      );
      onDone(target);
    } catch (e) {
      if (isUnauthorized(e)) return onAuthLost();
      setError(errorMessage(e));
      setPhase('failed');
    }
  };

  const discard = async () => {
    const target = created.current;
    if (target) await api(`/api/admin/rooms/${target.id}`, { method: 'DELETE' }).catch(() => undefined);
    dialog.current?.close();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (phase === 'ready' && plan && name.trim() && !tooBig) void run();
  };

  const pct = items.length > 0 ? Math.round((done / items.length) * 100) : 100;

  return (
    <dialog
      ref={dialog}
      className="dialog dup-dialog"
      onClose={onClose}
      onCancel={(e) => {
        if (phase !== 'ready') e.preventDefault();
      }}
    >
      <form onSubmit={submit}>
        <div className="dialog-head">
          <h2>연수방 복제</h2>
          {phase === 'ready' && (
            <button type="button" className="icon-btn" aria-label="닫기" onClick={() => dialog.current?.close()}>
              <X size={20} />
            </button>
          )}
        </div>
        <p className="dup-from">
          <b>{room.name}</b>의 강사 자료를 새 연수방으로 복사해요. 제출함과 접속 기록은 복사하지 않아요.
        </p>

        <label className="field">
          <span className="field-label">새 연수방 이름</span>
          <input
            className="input"
            value={name}
            maxLength={MAX_ROOM_NAME}
            disabled={phase !== 'ready'}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="field-help">입장코드는 새로 정해져요.</span>
        </label>

        <div className="dup-options">
          <label className="opt-check">
            <input type="checkbox" checked={queue} disabled={phase !== 'ready'} onChange={(e) => setQueue(e.target.checked)} />
            <span>
              <b>모두 ‘보낼 준비’에 넣기</b>
              <small>수업 중에 하나씩 보내요. 끄면 지금 순서대로 바로 보이는 상태로 복사해요.</small>
            </span>
          </label>
          {sharedCount > 0 && (
            <label className="opt-check">
              <input
                type="checkbox"
                checked={withShared}
                disabled={phase !== 'ready'}
                onChange={(e) => setWithShared(e.target.checked)}
              />
              <span>
                <b>지난 연수생 이름이 붙은 공유 자료도 복사 ({sharedCount}개)</b>
                <small>기본은 빼요. 다음 기수 연수생에게 이전 연수생 이름이 보이지 않게요.</small>
              </span>
            </label>
          )}
        </div>

        <div className="dup-summary">
          {!plan ? (
            <span className="muted">복사할 자료를 세는 중…</span>
          ) : (
            <>
              <span>
                자료 <b>{items.length}개</b>
                {bytes > 0 && (
                  <>
                    {' '}
                    · 파일 <b>{formatBytes(bytes)}</b>
                  </>
                )}
              </span>
              <span className="muted">남은 저장 공간 {formatBytes(free)}</span>
            </>
          )}
        </div>
        {tooBig && (
          <p className="form-error" role="alert">
            저장 공간이 모자라요. 지난 연수방을 지우거나, 공유 자료를 빼고 다시 해 주세요.
          </p>
        )}

        {phase !== 'ready' && (
          <div className="dup-progress" role="status">
            <div className="progress">
              <span style={{ width: `${Math.max(2, pct)}%` }} />
            </div>
            <span>
              {phase === 'copying'
                ? created.current
                  ? `자료 복사 중 ${done}/${items.length}`
                  : '새 연수방을 만드는 중…'
                : `복사가 멈췄어요 (${done}/${items.length})`}
            </span>
          </div>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          {phase === 'failed' ? (
            <>
              {created.current && (
                <button type="button" className="btn btn-ghost" onClick={() => void discard()}>
                  만든 연수방 지우기
                </button>
              )}
              {created.current && (
                <button type="button" className="btn" onClick={() => created.current && onDone(created.current)}>
                  여기까지만 열기
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={() => void run()}>
                이어서 다시 시도
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                disabled={phase !== 'ready'}
                onClick={() => dialog.current?.close()}
              >
                취소
              </button>
              <button type="submit" className="btn btn-primary" disabled={phase !== 'ready' || !plan || !name.trim() || tooBig}>
                <CopyPlus size={16} />
                {phase === 'copying' ? '복사하는 중…' : '복제하기'}
              </button>
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}
