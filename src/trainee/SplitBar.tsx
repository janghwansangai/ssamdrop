import {
  AppWindow,
  ChevronDown,
  ChevronUp,
  Columns2,
  ExternalLink,
  LayoutGrid,
  PictureInPicture2,
  RotateCcw,
  Undo2,
  X,
  ZoomOut,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { LayoutPicker, type SplitLink, WidthPicker, ZoomKeys } from '../components/LayoutPicker';
import { cls, hostOf } from '../lib/format';
import { detectOS, looksSplit, type OS } from '../lib/platform';
import { loadFlag, saveFlag } from '../lib/storage';

// 연수생 화면 위쪽 '화면 나누기' 줄
//  ◧ 나란히 열기 — 실습 사이트 창(왼쪽)과 자료창(오른쪽)을 화면에 맞춰 엶 (한 번에)
//  화면 배치 ▾ — 그림으로 고르기: 나란히 · 오른쪽에 붙이기 · 떠 있는 작은 창 (+ 직접 나누는 방법 안내)

export type { SplitLink };

function useLooksSplit(): boolean {
  const [split, setSplit] = useState(looksSplit);
  useEffect(() => {
    const onResize = () => setSplit(looksSplit());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return split;
}

export function SplitBar({
  practiceUrl,
  links,
  ratio,
  onRatio,
  onSplit,
  pipSupported,
  onPip,
}: {
  practiceUrl?: string;
  /** 받은 링크 (최근 것부터) — 왼쪽 창에 골라 열 수 있음 */
  links: SplitLink[];
  ratio: number;
  onRatio: (ratio: number) => void;
  /** url: 왼쪽 창에 열 주소 (null이면 자료창만) */
  onSplit: (url: string | null) => void;
  pipSupported: boolean;
  onPip: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => loadFlag('splitHint') === 'min');
  const split = useLooksSplit();

  if (hidden) {
    return (
      <button
        type="button"
        className="split-mini"
        onClick={() => {
          setHidden(false);
          saveFlag('splitHint', 'full');
        }}
      >
        <Columns2 size={14} />
        화면 나누기
      </button>
    );
  }

  return (
    <div className={cls('split-bar', split && 'is-split', open && 'is-open')}>
      <div className="split-row">
        <span className="split-icon" aria-hidden="true">
          <Columns2 size={16} />
        </span>
        <span className="split-text">
          {split ? (
            <>
              <b>나눠서 보고 있어요</b> ✅
            </>
          ) : (
            <>
              <b>화면 나누기</b>
              <span className="split-sub">실습 화면 옆에 자료를 두고 보세요</span>
            </>
          )}
        </span>
        <div className="split-actions">
          {practiceUrl && (
            <button
              type="button"
              className="split-btn is-main"
              onClick={() => onSplit(practiceUrl)}
              title={`실습 사이트(${hostOf(practiceUrl)})는 왼쪽, 자료창은 오른쪽에 나란히 놓아요`}
            >
              <Columns2 size={15} />
              <span className="split-btn-label">나란히 열기</span>
            </button>
          )}
          <button
            type="button"
            className={cls('split-btn', !practiceUrl && 'is-main', 'is-layout')}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            title="화면 배치를 그림으로 골라요 (나란히 · 오른쪽에 붙이기 · 떠 있는 작은 창) + 직접 나누는 방법 안내"
          >
            <LayoutGrid size={15} />
            <span className="split-btn-label">화면 배치</span>
            {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {open && (
        <div className="split-menu is-picker">
          <LayoutPicker
            who="trainee"
            practiceUrl={practiceUrl}
            links={links}
            ratio={ratio}
            onRatio={onRatio}
            pipSupported={pipSupported}
            onFloat={() => {
              setOpen(false);
              onPip();
            }}
            onSide={(url) => {
              setOpen(false);
              onSplit(url);
            }}
            onHideBar={() => {
              setHidden(true);
              saveFlag('splitHint', 'min');
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * 나란히 열기로 연 자료창(오른쪽)의 위쪽 줄
 *  윗줄: 이 창 이름 + [화면 배치 ▾] (큰 화면으로 · 오른쪽에 붙이기 · 떠 있는 작은 창 …로 바꾸기)
 *  도구: 실습 사이트 열기 · 폭 단추 · ↺ (좁으면 아랫줄로)
 */
export function PanelBar({
  practiceUrl,
  blocked,
  onOpenPractice,
  onPlace,
  ratio,
  onRatio,
  label = '자료창',
  picker,
  kept = 0,
  onReopen,
  onDismissKept,
}: {
  practiceUrl?: string;
  blocked: boolean;
  /** 실습 창이 이미 열려 있어 새로 열지 않았음 (쌤드롭이 옮길 수 없는 사이트) · 0: 없음, 값이 바뀌면 안내를 다시 보여 줌 */
  kept?: number;
  /** [새로 열기]: 실습 창을 닫았거나 못 찾을 때 새로 엶 */
  onReopen?: () => void;
  onDismissKept?: () => void;
  onOpenPractice: () => void;
  onPlace: () => void;
  /** 이 창의 폭 (바꾸면 바로 그 폭으로 오른쪽에 다시 놓음) */
  ratio: number;
  onRatio: (ratio: number) => void;
  /** 위쪽 줄 이름 (강사: '강사 작은 창') */
  label?: string;
  /** [화면 배치 ▾]를 누르면 펼칠 그림 카드 (close: 펼친 것 닫기) */
  picker?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cls('split-bar is-panel', blocked && 'is-blocked', open && 'is-open')}>
      <div className="split-row panel-row">
        <span className="split-icon" aria-hidden="true">
          <Columns2 size={16} />
        </span>
        <span className="split-text">
          <b>{label}</b>
          <span className="split-sub">
            {practiceUrl ? `왼쪽 창에서 ${hostOf(practiceUrl)} 실습` : '왼쪽에 실습할 프로그램을 놓으세요'}
          </span>
        </span>
        {picker && (
          <button
            type="button"
            className="split-btn is-layout panel-layout"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            title="화면 배치 바꾸기 — 큰 화면으로 · 오른쪽에 붙이기 · 떠 있는 작은 창"
          >
            <LayoutGrid size={15} />
            <span className="split-btn-label">화면 배치</span>
            {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        )}
        <div className="split-actions panel-tools">
          {practiceUrl && (
            <button
              type="button"
              className={cls('split-btn is-main', blocked && 'is-pulse')}
              onClick={onOpenPractice}
              title={`${hostOf(practiceUrl)}를 왼쪽 창에 열어요 (이미 열려 있으면 새로 열지 않아요)`}
            >
              <ExternalLink size={15} />
              <span className="split-btn-label">실습 사이트 열기</span>
            </button>
          )}
          <WidthPicker ratio={ratio} onRatio={onRatio} compact />
          <button
            type="button"
            className="split-btn is-icon"
            onClick={onPlace}
            title="이 창을 화면 오른쪽 자리에 다시 맞춰요"
            aria-label="화면 오른쪽 자리에 다시 맞추기"
          >
            <RotateCcw size={15} />
          </button>
        </div>
      </div>
      {open && picker && <div className="split-menu is-picker">{picker(() => setOpen(false))}</div>}
      {blocked && practiceUrl ? (
        <p className="split-callout" role="alert">
          브라우저가 두 번째 창을 막았어요. 위의 <b>실습 사이트 열기</b>를 한 번 더 눌러 주세요. 그래도 안 열리면 주소창
          오른쪽의 팝업 차단 아이콘을 눌러 ‘항상 허용’을 골라 주세요.
        </p>
      ) : kept > 0 && practiceUrl ? (
        <KeptNote key={kept} host={hostOf(practiceUrl)} onReopen={onReopen} onDismiss={onDismissKept} />
      ) : (
        <ZoomTip />
      )}
    </div>
  );
}

/** 그 창을 왼쪽 절반에 붙이는 법 (운영체제별) */
function SnapLeft({ os }: { os: OS }) {
  if (os === 'mac') {
    return (
      <>
        Dock에서 그 창을 앞으로 가져온 뒤, 왼쪽 위 <b>초록 단추</b>에 마우스를 올려 ‘화면 왼쪽에 타일’을 골라요.
      </>
    );
  }
  return (
    <>
      작업 표시줄에서 그 창을 눌러 앞으로 가져온 뒤 <kbd>⊞ Win</kbd>+<kbd>←</kbd> 를 눌러 왼쪽에 붙여요.
    </>
  );
}

/**
 * 실습 창이 이미 있어서 새로 열지 않았을 때의 안내.
 * ChatGPT·Gemini 같은 사이트는 보안 설정 때문에 쌤드롭이 그 창을 찾거나 옮길 수 없어서 직접 옮기게 함.
 */
function KeptNote({ host, onReopen, onDismiss }: { host: string; onReopen?: () => void; onDismiss?: () => void }) {
  const [os] = useState(detectOS);
  return (
    <div className="split-kept" role="status">
      <AppWindow size={16} aria-hidden="true" />
      <div className="split-kept-text">
        <b>{host} 실습 창은 이미 열려 있어서 새로 열지 않았어요.</b>
        <span>
          이 사이트는 보안 설정 때문에 쌤드롭이 창을 옮길 수 없어요. <SnapLeft os={os} />
        </span>
      </div>
      <div className="split-kept-actions">
        {onReopen && (
          <button
            type="button"
            className="split-btn"
            onClick={onReopen}
            title="실습 창을 닫았거나 찾을 수 없으면 왼쪽에 새로 열어요"
          >
            <ExternalLink size={14} />
            <span>새로 열기</span>
          </button>
        )}
        {onDismiss && (
          <button type="button" className="nb-icon" aria-label="안내 닫기" title="알겠어요" onClick={onDismiss}>
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** 자료창 안: 왼쪽 사이트가 잘릴 때 배율 줄이는 법 (한 번 보면 '알겠어요'로 닫음) */
function ZoomTip() {
  const [os] = useState(detectOS);
  const [show, setShow] = useState(() => loadFlag('zoomTip') !== 'done');
  if (!show) return null;
  return (
    <p className="split-zoomtip">
      <ZoomOut size={14} />
      <span>
        왼쪽 사이트가 잘려 보이면 그 창을 누르고 <ZoomKeys os={os} /> — 배율을 줄이면 다음에도 기억해요.
      </span>
      <button
        type="button"
        className="nb-icon"
        aria-label="안내 닫기"
        title="알겠어요"
        onClick={() => {
          setShow(false);
          saveFlag('zoomTip', 'done');
        }}
      >
        <X size={14} />
      </button>
    </p>
  );
}

/** 자료창을 위에 띄워 둔 동안 원래 탭에 보이는 화면 */
export function PipPlaceholder({ roomName, onReturn }: { roomName: string; onReturn: () => void }) {
  return (
    <div className="pip-away">
      <div className="pip-away-card">
        <span className="pip-away-icon" aria-hidden="true">
          <PictureInPicture2 size={30} />
        </span>
        <h1>자료창을 위에 띄워 두었어요</h1>
        <p>
          <b>{roomName}</b> 자료는 작은 창에서 계속 받아요. 다른 프로그램을 눌러도 그 창은 위에 떠 있어요.
          <br />창 크기와 위치는 모서리·제목 줄을 마우스로 끌어 바꿀 수 있어요.
          <br />이 창을 닫으면 작은 창도 함께 닫혀요 — 최소화(<kbd>—</kbd>)해 두세요.
        </p>
        <button type="button" className="btn btn-primary" onClick={onReturn}>
          <Undo2 size={16} />
          여기로 되돌리기
        </button>
      </div>
    </div>
  );
}
