import { Check, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { desk, deskOS } from '../lib/desk';

// 🗑 사이드바 ⋯ → 이 PC에서 지우기 (설치 제거): 연수가 끝난 PC(연수장 공용 PC 등)에서 프로그램과 흔적을 한 번에.
// 실제로 지우는 일은 프로그램이 함 (desktop/src-tauri/src/uninstall.rs) — 되면 사이드바가 바로 꺼짐

const GONE = ['쌤드롭 사이드바 프로그램', '연결한 주소 · 설정', '이 PC의 로그인 상태 (강사 화면 포함)', '이 PC에 저장한 Cloudflare 열쇠'];
const KEPT = ['내 연수 서버와 연수방 · 자료 (Cloudflare 계정)', '내려받아 저장한 파일'];

export default function DeskUninstall({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
    void desk.setHold(true); // 자동 숨김이어도 묻는 동안은 숨지 않게
    return () => void desk.setHold(false);
  }, []);

  const run = async () => {
    setBusy(true);
    setError('');
    const why = await desk.uninstall();
    // 지우기 시작했으면 곧 프로그램이 끝남 → '지우는 중…' 그대로 둠
    if (why) {
      setBusy(false);
      setError(why);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="dialog uninstall-dialog"
      aria-labelledby="uninstall-title"
      onClose={onClose}
      onCancel={(e) => busy && e.preventDefault()}
    >
      <div className="uninstall-body">
        <div className="dialog-head">
          <h2 id="uninstall-title">이 PC에서 사이드바 지우기</h2>
          <button type="button" className="icon-btn" aria-label="닫기" disabled={busy} onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>
        <p className="uninstall-lead">연수가 끝난 PC에서 쓰세요. 지우면 사이드바가 바로 꺼져요.</p>
        <div className="uninstall-lists">
          <section className="is-gone">
            <h3>지워요</h3>
            <ul>
              {GONE.map((t) => (
                <li key={t}>
                  <Trash2 size={14} aria-hidden="true" />
                  {t}
                </li>
              ))}
            </ul>
          </section>
          <section className="is-kept">
            <h3>그대로 남아요</h3>
            <ul>
              {KEPT.map((t) => (
                <li key={t}>
                  <Check size={14} aria-hidden="true" />
                  {t}
                </li>
              ))}
            </ul>
          </section>
        </div>
        {deskOS() === 'mac' && (
          <p className="uninstall-note">프로그램을 지울 권한이 없는 PC에서는 Finder가 열려요. 쌤드롭 사이드바를 휴지통으로 옮겨 주세요.</p>
        )}
        {error && (
          <p className="uninstall-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => dialog.current?.close()}>
            취소
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run()}>
            <Trash2 size={16} />
            {busy ? '지우는 중…' : '지우고 끝내기'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
