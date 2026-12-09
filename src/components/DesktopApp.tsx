import { AppWindow, ChevronsRight, Download, Laptop, MonitorDown, Pin, ShieldAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type DesktopFile, type DesktopLatest, downloadHref, fetchLatest, sidebarLink } from '../lib/desktopApp';
import { cls, formatBytes } from '../lib/format';
import { detectOS, isMobile } from '../lib/platform';
import { isDesk } from '../lib/desk';

// 🖥 PC 프로그램 받기: 쌤드롭을 화면 오른쪽에 붙는 사이드바 프로그램으로 (윈도우용·맥용)

/** 메뉴에 넣는 '사이드바 프로그램 받기' 아이콘 (휴대폰·사이드바 프로그램 안에서는 숨김) */
export function DesktopAppButton({ className = 'icon-btn' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [hidden] = useState(() => isMobile() || isDesk());
  if (hidden) return null;
  return (
    <>
      <button
        type="button"
        className={cls(className, 'desktop-app-btn')}
        aria-label="PC 프로그램 받기"
        title="PC 프로그램 받기 — 화면 오른쪽에 붙는 쌤드롭 사이드바 (윈도우·맥)"
        onClick={() => setOpen(true)}
      >
        <MonitorDown size={18} />
      </button>
      {open && <DesktopAppDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function WindowsMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M3 5.5 10.5 4.4v7.1H3zm8.5-1.2L21 3v8.5h-9.5zM3 12.5h7.5v7.1L3 18.5zm8.5 0H21V21l-9.5-1.3z" />
    </svg>
  );
}

export function DesktopAppDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [latest, setLatest] = useState<DesktopLatest | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [os] = useState(detectOS);
  const mine: 'windows' | 'mac' = os === 'mac' ? 'mac' : 'windows';
  const [guide, setGuide] = useState<'windows' | 'mac'>(mine);

  useEffect(() => {
    dialog.current?.showModal();
    void fetchLatest().then((l) => {
      setLatest(l);
      setLoaded(true);
    });
  }, []);

  const order: Array<'windows' | 'mac'> = mine === 'mac' ? ['mac', 'windows'] : ['windows', 'mac'];

  return (
    <dialog ref={dialog} className="dialog desktop-dialog" onClose={onClose}>
      <div className="desktop-body">
        <div className="dialog-head">
          <h2>PC 프로그램 받기</h2>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>

        <div className="desktop-hero">
          <SidebarPicture />
          <div className="desktop-hero-text">
            <b>쌤드롭 사이드바</b>
            <p>쌤드롭이 화면 오른쪽에 붙어 있어요. PPT·한글·실습 사이트를 크게 쓰면서 자료를 바로 받고 보내요.</p>
            <ul>
              <li>
                <Pin size={14} />
                <span>
                  <b>고정</b> — 늘 보여요{mine === 'windows' && ' · 다른 창을 최대화하면 사이드바 옆에 딱 맞춰져요'}
                </span>
              </li>
              <li>
                <ChevronsRight size={14} />
                <span>
                  <b>자동 숨김</b> — 마우스가 떠나면 숨고, 화면 오른쪽 끝에 대면 나와요
                </span>
              </li>
            </ul>
          </div>
        </div>

        <div className="desktop-downloads">
          {order.map((k) => (
            <DownloadCard key={k} kind={k} file={latest?.[k]} primary={k === mine} loaded={loaded} />
          ))}
        </div>
        {latest?.version && <p className="desktop-version">버전 {latest.version} · 쌤드롭 화면은 설치 뒤에도 늘 최신으로 열려요</p>}

        <div className="desktop-open">
          <span className="desktop-open-text">
            <b>이미 설치했어요</b>
            <span>
              사이드바를 열고 이 쌤드롭 주소(<b>{window.location.host}</b>)로 연결해요. 프로그램이 한 번 더 물어봐요.
            </span>
          </span>
          <a className="btn btn-soft" href={sidebarLink()}>
            <AppWindow size={16} />
            사이드바로 열기
          </a>
        </div>

        <section className="desktop-guide">
          <div className="desktop-guide-head">
            <ShieldAlert size={16} />
            <b>처음 설치할 때 경고 창이 떠요</b>
            <span className="desktop-guide-tabs" role="tablist">
              {(['windows', 'mac'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={guide === k}
                  className={cls(guide === k && 'is-on')}
                  onClick={() => setGuide(k)}
                >
                  {k === 'windows' ? '윈도우' : '맥'}
                </button>
              ))}
            </span>
          </div>
          {guide === 'windows' ? (
            <ol>
              <li>
                받은 설치 파일(<b>.exe</b>)을 열어요.
              </li>
              <li>
                파란 <b>‘Windows의 PC 보호’</b> 창이 뜨면 <b>추가 정보</b> → <b>실행</b>을 눌러요.
              </li>
              <li>설치가 끝나면 바탕화면·시작 메뉴의 쌤드롭 사이드바 아이콘으로 열어요. (관리자 권한은 필요 없어요)</li>
            </ol>
          ) : (
            <ol>
              <li>
                받은 <b>.dmg</b> 파일을 열고, 쌤드롭 사이드바 아이콘을 <b>응용 프로그램</b> 폴더로 끌어 놓아요.
              </li>
              <li>
                처음 열 때 <b>‘확인할 수 없음’</b> 창이 뜨면 <b>완료</b>를 눌러요.
              </li>
              <li>
                <b>시스템 설정</b> → <b>개인정보 보호 및 보안</b> → 아래쪽 <b>그래도 열기</b>를 누르고 암호를 입력해요. (처음 한 번만)
              </li>
            </ol>
          )}
          <p className="desktop-guide-why">
            유료 개발자 인증서로 서명하지 않은 프로그램이라 뜨는 안내예요. 이 받기 창에서 받은 파일이면 안심하고 열어도 돼요.
          </p>
        </section>
      </div>
    </dialog>
  );
}

function DownloadCard({
  kind,
  file,
  primary,
  loaded,
}: {
  kind: 'windows' | 'mac';
  file?: DesktopFile;
  primary: boolean;
  loaded: boolean;
}) {
  const name = kind === 'windows' ? '윈도우용' : '맥용';
  const sub = kind === 'windows' ? 'Windows 10 · 11' : 'macOS 11 이상 · 인텔·애플 실리콘';
  return (
    <div className={cls('desktop-card', primary && 'is-mine')}>
      <span className="desktop-card-icon" aria-hidden="true">
        {kind === 'windows' ? <WindowsMark size={22} /> : <Laptop size={22} />}
      </span>
      <span className="desktop-card-text">
        <b>
          {name}
          {primary && <small>이 컴퓨터</small>}
        </b>
        <span>
          {sub}
          {file && ` · ${formatBytes(file.size)}`}
        </span>
      </span>
      {file ? (
        <a
          className={cls('btn', primary ? 'btn-primary' : 'btn-soft')}
          href={downloadHref(file)}
          download={file.file}
          rel="noopener noreferrer"
        >
          <Download size={16} />
          받기
        </a>
      ) : (
        <span className="desktop-card-wait">{loaded ? '준비 중' : '…'}</span>
      )}
    </div>
  );
}

/** 화면 오른쪽에 붙은 사이드바 그림 */
function SidebarPicture() {
  return (
    <svg className="desktop-pic" viewBox="0 0 120 80" aria-hidden="true">
      <rect x="1" y="1" width="118" height="70" rx="6" className="dp-screen" />
      <rect x="6" y="6" width="74" height="60" rx="3" className="dp-app" />
      <rect x="11" y="12" width="40" height="5" rx="2" className="dp-line" />
      <rect x="11" y="21" width="60" height="4" rx="2" className="dp-line is-soft" />
      <rect x="11" y="28" width="52" height="4" rx="2" className="dp-line is-soft" />
      <rect x="84" y="6" width="31" height="60" rx="3" className="dp-side" />
      <rect x="88" y="11" width="23" height="4" rx="2" className="dp-side-line" />
      <rect x="88" y="19" width="23" height="11" rx="2" className="dp-side-card" />
      <rect x="88" y="33" width="23" height="11" rx="2" className="dp-side-card" />
      <rect x="88" y="54" width="23" height="7" rx="2" className="dp-side-line" />
      <rect x="50" y="71" width="20" height="6" className="dp-stand" />
      <rect x="40" y="76" width="40" height="3" rx="1.5" className="dp-stand" />
    </svg>
  );
}
