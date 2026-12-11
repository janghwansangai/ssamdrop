import {
  ArrowLeftRight,
  Bug,
  Globe,
  Server,
  ChevronsRight,
  ExternalLink,
  Ellipsis,
  Monitor,
  Pin,
  Power,
  RefreshCw,
  Sparkles,
  Trash2,
  Users,
  GraduationCap,
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { type DeskMode, desk, deskCanSwitch, deskCanUninstall, deskOS, deskVersion, useDeskState } from '../lib/desk';
import { fetchLatest, isNewer } from '../lib/desktopApp';
import { openReport } from '../lib/report';
import { cls, hostOf } from '../lib/format';
import { loadFlag, saveFlag } from '../lib/storage';
import { TEXT_SCALES } from '../trainee/usePip';
import DeskUninstall from './DeskUninstall';
import { useToast } from './Toaster';
import { Logo, usePopover } from './ui';

// 🖥 사이드바 프로그램 맨 위 얇은 줄: 고정 / 자동 숨김, 폭·글자 크기·모니터, 강사↔연수생 화면 바꾸기.
// (프로그램 창에는 운영체제 제목 줄이 없어서 이 줄이 제목 줄 노릇을 함)

const WIDTHS = [
  { value: 340, label: '좁게' },
  { value: 400, label: '보통' },
  { value: 480, label: '넓게' },
] as const;

const MIN_W = 300;
const MAX_W = 720;

export function loadDeskText(): number {
  const n = Number(loadFlag('deskText'));
  return TEXT_SCALES.some((s) => s.value === n) ? n : 1;
}

export function applyDeskText(scale: number): void {
  document.documentElement.style.zoom = scale === 1 ? '' : String(scale);
}

export function DeskBar() {
  const state = useDeskState();
  const toast = useToast();
  const menu = usePopover();
  const admin = document.documentElement.dataset.app === 'admin';
  const [text, setText] = useState(loadDeskText);
  const [uninstall, setUninstall] = useState(false);
  const [update, setUpdate] = useState<string | null>(null);
  const [ready, setReady] = useState<string | null>(null);

  // 받은 파일이 다 저장되면 알림 (프로그램이 '다운로드' 폴더에 저장)
  useEffect(() => {
    const d = window.__SSAMDROP_DESK__;
    if (!d) return;
    d.onDownload = (f) => {
      if (f.ok) toast(`‘${f.name}’ 파일을 다운로드 폴더에 저장했어요.`, 'success');
      else toast(`‘${f.name}’ 파일을 받지 못했어요. 다시 눌러 주세요.`, 'error');
    };
    return () => {
      d.onDownload = undefined;
    };
  }, [toast]);

  // 새 버전이 나왔는지 (쌤드롭 화면 자체는 늘 최신)
  // - 0.2부터: 프로그램이 스스로 새 버전을 받아 둠 → 받아 두었으면 [새 버전으로 다시 시작]
  // - 0.1.x: 받기 화면을 열어 직접 설치
  const autoUpdate = deskCanSwitch();
  useEffect(() => {
    if (autoUpdate) {
      void desk.updateReady().then((v) => setReady(v ?? null));
      return;
    }
    void fetchLatest().then((l) => {
      if (l && isNewer(l.version, deskVersion())) setUpdate(l.version);
    });
  }, [autoUpdate, menu.open]);

  // 숨어 있다 다시 나올 때 살짝 밝아지며 나타남 · 숨을 때 열린 메뉴는 닫음
  const shown = state?.shown ?? true;
  const wasShown = useRef(shown);
  const closeMenu = menu.setOpen;
  useEffect(() => {
    const before = wasShown.current;
    wasShown.current = shown;
    if (!shown) {
      closeMenu(false);
      return;
    }
    if (before) return;
    const root = document.documentElement;
    root.classList.add('desk-enter');
    const t = window.setTimeout(() => root.classList.remove('desk-enter'), 220);
    return () => window.clearTimeout(t);
  }, [shown, closeMenu]);

  const mode = state?.mode ?? 'pinned';
  const setMode = (m: DeskMode) => {
    if (m === mode) return;
    void desk.setMode(m);
    toast(
      m === 'autohide'
        ? '자동 숨김: 마우스를 화면 오른쪽 끝에 대면 다시 나와요.'
        : deskOS() === 'mac'
          ? '고정: 사이드바가 늘 보여요. 다른 창은 사이드바 왼쪽에 맞춰 놓아 주세요.'
          : '고정: 사이드바가 늘 보여요. 다른 창을 최대화하면 사이드바 옆에 맞춰져요.',
    );
  };

  const changeText = (s: number) => {
    setText(s);
    saveFlag('deskText', String(s));
    applyDeskText(s);
  };

  const width = state?.width ?? 400;
  const nearest = WIDTHS.reduce((a, b) => (Math.abs(b.value - width) < Math.abs(a.value - width) ? b : a)).value;

  return (
    <>
      <div className={cls('desk-bar', admin && 'is-admin')} role="toolbar" aria-label="사이드바">
        <span className="desk-brand" title={`연결된 쌤드롭: ${window.location.origin}`}>
          <Logo size={18} withName={false} />
          <span className="desk-brand-text">
            <span className="desk-brand-top">
              <b>쌤드롭</b>
              <span className="desk-who">{admin ? '강사' : '연수생'}</span>
            </span>
            <span className="desk-host">{window.location.host}</span>
          </span>
        </span>
        <span className="desk-seg" role="group" aria-label="사이드바 보이는 방식">
          <button
            type="button"
            className={cls(mode === 'pinned' && 'is-on')}
            aria-pressed={mode === 'pinned'}
            title="고정 — 사이드바가 늘 보여요"
            onClick={() => setMode('pinned')}
          >
            <Pin size={13} />
            고정
          </button>
          <button
            type="button"
            className={cls(mode === 'autohide' && 'is-on')}
            aria-pressed={mode === 'autohide'}
            title="자동 숨김 — 마우스가 떠나면 숨고, 화면 오른쪽 끝에 대면 나와요"
            onClick={() => setMode('autohide')}
          >
            <ChevronsRight size={13} />
            자동 숨김
          </button>
        </span>
        {mode === 'autohide' && (
          <button type="button" className="desk-icon" title="지금 숨기기" aria-label="지금 숨기기" onClick={() => void desk.hide()}>
            <ChevronsRight size={16} />
          </button>
        )}
        <span className="pop-wrap" ref={menu.ref}>
          <button
            type="button"
            className={cls('desk-icon', menu.open && 'is-on', (update || ready) && 'has-dot')}
            aria-label="사이드바 설정"
            title="폭 · 글자 크기 · 화면 바꾸기"
            aria-haspopup="menu"
            aria-expanded={menu.open}
            onClick={() => menu.setOpen(!menu.open)}
          >
            <Ellipsis size={16} />
          </button>
          {menu.open && (
            <span className="popover menu desk-menu" role="menu">
              <span className="pip-menu-label">사이드바 폭</span>
              <span className="desk-widths" role="group" aria-label="사이드바 폭">
                {WIDTHS.map((w) => (
                  <button
                    key={w.value}
                    type="button"
                    className={cls(nearest === w.value && 'is-on')}
                    aria-pressed={nearest === w.value}
                    onClick={() => void desk.setWidth(w.value)}
                  >
                    <span className="desk-width-pic" style={{ width: 6 + (w.value - 300) / 15 }} aria-hidden="true" />
                    {w.label}
                  </button>
                ))}
              </span>
              <span className="pip-menu-label">글자 크기</span>
              <span className="pip-text-scales" role="group" aria-label="글자 크기">
                {TEXT_SCALES.map((t, i) => (
                  <button
                    key={t.value}
                    type="button"
                    className={cls(text === t.value && 'is-on')}
                    aria-pressed={text === t.value}
                    title={t.label}
                    aria-label={t.label}
                    onClick={() => changeText(t.value)}
                  >
                    <span style={{ fontSize: 12 + i * 3 }}>가</span>
                  </button>
                ))}
              </span>
              {state && state.monitors.length > 1 && (
                <>
                  <span className="pip-menu-label">붙일 모니터</span>
                  {state.monitors.map((m, i) => (
                    <button
                      key={m.label + i}
                      type="button"
                      role="menuitemradio"
                      aria-checked={state.monitor === i}
                      className={cls(state.monitor === i && 'is-current')}
                      onClick={() => {
                        menu.setOpen(false);
                        void desk.setMonitor(i);
                      }}
                    >
                      <Monitor size={15} />
                      {m.label}
                      {m.primary && <small>주 모니터</small>}
                    </button>
                  ))}
                </>
              )}
              <span className="menu-sep" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  menu.setOpen(false);
                  window.location.assign(admin ? '/' : '/admin');
                }}
              >
                {admin ? <Users size={15} /> : <GraduationCap size={15} />}
                {admin ? '연수생 화면으로' : '강사 화면으로'}
                <ArrowLeftRight size={13} className="desk-menu-tail" />
              </button>
              <button type="button" role="menuitem" onClick={() => window.location.reload()}>
                <RefreshCw size={15} />
                새로 고침
              </button>
              {deskCanSwitch() && (
                <>
                  <span className="menu-sep" />
                  <span className="pip-menu-label desk-menu-host">
                    연결된 주소 <b>{window.location.host}</b>
                  </span>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      menu.setOpen(false);
                      void desk.connectScreen();
                    }}
                  >
                    <Globe size={15} />
                    다른 연수 주소로 바꾸기
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      menu.setOpen(false);
                      void desk.setupScreen();
                    }}
                  >
                    <Server size={15} />내 연수 서버 (만들기·새 버전)
                  </button>
                </>
              )}
              {ready && (
                <button
                  type="button"
                  role="menuitem"
                  className="desk-update"
                  onClick={() => {
                    menu.setOpen(false);
                    // 설치되면 프로그램이 다시 켜져서 여기로 돌아오지 않음 — 돌아왔으면 설치하지 못한 것
                    void desk.updateRestart().then(() => {
                      setReady(null);
                      toast('새 버전을 설치하지 못했어요. 사이드바를 끝냈다가 다시 켜 주세요.', 'error');
                    });
                  }}
                >
                  <Sparkles size={15} />새 버전({ready})으로 다시 시작
                </button>
              )}
              {update && (
                <button
                  type="button"
                  role="menuitem"
                  className="desk-update"
                  onClick={() => {
                    menu.setOpen(false);
                    void desk.openUrl(`${window.location.origin}/?app=download`);
                    toast('브라우저에서 새 버전을 받아 설치해 주세요. 설치하면 이 프로그램이 새 버전으로 바뀌어요.');
                  }}
                >
                  <Sparkles size={15} />새 버전 받기 ({update})
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  menu.setOpen(false);
                  openReport(admin ? '사이드바 강사 화면' : '사이드바 연수생 화면');
                }}
              >
                <Bug size={15} />
                오류 신고
              </button>
              <span className="menu-sep" />
              <button type="button" role="menuitem" className="menu-danger" onClick={() => void desk.quit()}>
                <Power size={15} />
                사이드바 끝내기
              </button>
              {deskCanUninstall() && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-danger"
                  onClick={() => {
                    menu.setOpen(false);
                    setUninstall(true);
                  }}
                >
                  <Trash2 size={15} />이 PC에서 지우기 (설치 제거)
                </button>
              )}
              <span className="desk-version">쌤드롭 사이드바 {deskVersion()}</span>
            </span>
          )}
        </span>
      </div>
      <ResizeGrip width={width} />
      {uninstall && <DeskUninstall onClose={() => setUninstall(false)} />}
    </>
  );
}

/** 왼쪽 가장자리를 끌어 폭 바꾸기 (오른쪽 끝은 화면에 붙은 채로) */
function ResizeGrip({ width }: { width: number }) {
  const drag = useRef<{ x: number; w: number; last: number; frame: number } | null>(null);
  const [active, setActive] = useState(false);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.screenX, w: width, last: width, frame: 0 };
    setActive(true);
    void desk.pause(60_000);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    // 화면 배율(zoom)과 상관없이 마우스가 움직인 만큼 (screenX는 CSS px 기준)
    const next = Math.round(Math.min(MAX_W, Math.max(MIN_W, d.w + (d.x - e.screenX))));
    if (next === d.last) return;
    d.last = next;
    if (!d.frame) {
      d.frame = window.requestAnimationFrame(() => {
        if (!drag.current) return;
        drag.current.frame = 0;
        void desk.setWidth(drag.current.last, true);
      });
    }
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setActive(false);
    void desk.pause(800);
    if (d) {
      window.cancelAnimationFrame(d.frame);
      void desk.setWidth(d.last);
    }
  };

  return (
    <div
      className={cls('desk-grip', active && 'is-active')}
      title="끌어서 사이드바 폭 바꾸기"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    />
  );
}

/** 연수생 사이드바: 실습 사이트를 기본 브라우저로 열기 (고정 + 윈도우면 최대화만 해도 옆에 딱 맞음) */
export function DeskPractice({ url }: { url: string }) {
  const [os] = useState(deskOS);
  const mode = useDeskState()?.mode ?? 'pinned';
  return (
    <div className="desk-practice">
      <button type="button" className="split-btn" onClick={() => void desk.openUrl(url)} title={url}>
        <ExternalLink size={14} />
        <span>
          실습 사이트 열기 <small>{hostOf(url)}</small>
        </span>
      </button>
      <span className="desk-practice-tip">
        {mode === 'autohide'
          ? '브라우저를 크게 써도 돼요 — 사이드바는 오른쪽 끝에 숨어 있어요.'
          : os === 'windows'
            ? '브라우저 창을 최대화하면 사이드바 옆에 딱 맞춰져요.'
            : '브라우저 창 오른쪽 끝을 사이드바 왼쪽까지 맞춰 주세요.'}
      </span>
    </div>
  );
}
