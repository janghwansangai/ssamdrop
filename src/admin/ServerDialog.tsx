import { Bug, Copy, Save, Sparkles, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { ServerSettings } from '../../shared/types';
import { useToast } from '../components/Toaster';
import { copyText } from '../components/ui';
import { api, errorMessage, isUnauthorized } from '../lib/api';
import { isNewer } from '../lib/desktopApp';
import { openReport } from '../lib/report';
import { addressLabel, setShortUrl, useSiteAddress } from '../lib/site';

// ⚙ 서버 설정: 이 쌤드롭 서버의 접속 주소, 짧은 주소(선택), 버전·새 버전 안내, 오류 신고

export function ServerDialog({
  onClose,
  onAuthLost,
  onLoaded,
}: {
  onClose: () => void;
  onAuthLost: () => void;
  onLoaded?: (s: ServerSettings) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const addr = useSiteAddress();
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [short, setShort] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    api<ServerSettings>('/api/admin/settings')
      .then((s) => {
        setSettings(s);
        setShort(s.shortUrl ? addressLabel(s.shortUrl) : '');
        onLoaded?.(s);
      })
      .catch((e: unknown) => (isUnauthorized(e) ? onAuthLost() : setError(errorMessage(e))));
  }, [onAuthLost, onLoaded]);

  const saved = settings?.shortUrl ? addressLabel(settings.shortUrl) : '';
  const changed = !!settings && short.trim() !== saved;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api<ServerSettings>('/api/admin/settings', { method: 'PUT', body: { shortUrl: short.trim() || null } });
      setSettings(s);
      setShortUrl(s.shortUrl);
      toast(s.shortUrl ? '짧은 주소를 저장했어요. 입장 안내 화면에 이 주소가 크게 보여요.' : '짧은 주소를 지웠어요.', 'success');
      dialog.current?.close();
    } catch (err) {
      if (isUnauthorized(err)) return onAuthLost();
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const update = settings?.latest && isNewer(settings.latest, settings.version) ? settings.latest : null;

  return (
    <dialog ref={dialog} className="dialog server-dialog" onClose={onClose}>
      <form onSubmit={save}>
        <div className="dialog-head">
          <h2>서버 설정</h2>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>

        <div className="field">
          <span className="field-label">이 쌤드롭 주소</span>
          <div className="server-address">
            <b>{addr.ownLabel}</b>
            <button
              type="button"
              className="btn btn-sm btn-soft"
              onClick={async () => {
                if (await copyText(window.location.origin)) toast('주소를 복사했어요.', 'success');
              }}
            >
              <Copy size={14} />
              복사
            </button>
          </div>
          <span className="field-help">연수생은 이 주소로 들어와요. 강사 화면은 이 주소 뒤에 /admin을 붙여 아무 브라우저에서나 열어요.</span>
        </div>

        <label className="field">
          <span className="field-label">짧은 주소 (선택)</span>
          <input
            className="input"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="예) bit.ly/우리연수"
            maxLength={300}
            value={short}
            disabled={!settings}
            onChange={(e) => setShort(e.target.value)}
          />
          <span className="field-help">
            이 서버로 넘겨 주는 짧은 주소를 따로 만들어 두었다면 넣어요. 입장 안내 화면에 이 주소가 크게 보여요. 비워 두면 위 주소를 보여 줘요.
          </span>
        </label>

        {update && (
          <div className="server-update" role="status">
            <Sparkles size={16} />
            <span>
              <b>새 버전 {update}이 나왔어요.</b> 사이드바 프로그램의 ⋯ 메뉴 → <b>[내 연수 서버]</b>에서 <b>[새 버전으로 바꾸기]</b>를
              눌러 주세요. 연수 중에는 누르지 마세요 (접속이 잠깐 끊겨요).
            </span>
          </div>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="server-report">
          <span>오류를 발견했거나 바라는 점이 있나요?</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => openReport('강사 서버 설정')}>
            <Bug size={14} />
            오류 신고
          </button>
        </div>

        <div className="dialog-actions server-actions">
          <span className="server-version">쌤드롭 {settings?.version ?? '…'}</span>
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            닫기
          </button>
          <button type="submit" className="btn btn-primary" disabled={!changed || busy}>
            <Save size={16} />
            {busy ? '저장하는 중…' : '저장'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
