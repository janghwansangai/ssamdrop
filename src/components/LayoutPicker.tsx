import {
  AppWindow,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  Globe,
  Link2,
  Maximize2,
  Pin,
  Plus,
  Presentation,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { cls, hostOf } from '../lib/format';
import { useInstall } from '../lib/install';
import { type BrowserName, browserVersion, detectBrowser, detectOS, type OS } from '../lib/platform';
import { normalizeUrl, RATIOS } from '../trainee/split';

// 🖥 화면 배치 고르기: 말 대신 '작은 화면 그림'으로 보여 주고, 누르면 바로 그렇게 놓음.
// 그림 카드 = 누르면 쌤드롭이 실제로 해 주는 것만. 브라우저 분할 보기·키보드 나누기처럼
// 사용자가 직접 해야 하는 것은 아래 '직접 나누는 방법(안내)'에 따로 모음 (헷갈리지 않게).
// 연수생 화면과 강사 화면이 같은 모양을 씀 (강사는 '나' 칸이 녹색).

export interface SplitLink {
  url: string;
  title?: string;
}

export type LayoutKind = 'full' | 'site' | 'right' | 'float';
type Kind = LayoutKind;

/** 그림 속 '쌤드롭' 칸 폭 — 실제 비율 그대로면 좁게(1/5)가 글자도 안 들어가서 조금 키워 그림 */
const SHOWN_WIDTH: Record<string, string> = { narrow: '27%', third: '36%', half: '50%' };

function shownWidth(ratio: number): string {
  const r = RATIOS.find((x) => x.value === ratio) ?? RATIOS[0];
  return SHOWN_WIDTH[r.flag] ?? '27%';
}

/** 작은 모니터 그림 */
function Diagram({ kind, ratio, left }: { kind: Kind; ratio: number; left?: string }) {
  const me = (
    <span className="lp-pane is-me" style={{ width: shownWidth(ratio) }}>
      쌤드롭
    </span>
  );
  return (
    <span className={cls('lp-mon', `is-${kind}`)} aria-hidden="true">
      {kind === 'site' && (
        // 새 창이 하나 더 '뿅' 하고 열리는 그림: 제목 줄이 있는 창 + '＋새 창' 꼬리표
        <>
          <span className="lp-pane is-site is-new">
            <span className="lp-titlebar" />
            <span className="lp-new-tag">
              <Plus size={9} strokeWidth={3} />새 창
            </span>
            <span className="lp-site-name">
              <Globe size={13} />
              <span>{left ?? '실습 사이트'}</span>
            </span>
          </span>
          {me}
        </>
      )}
      {kind === 'right' && (
        // 쌤드롭만 오른쪽으로 옮기는 그림: 점선 쌤드롭(지금 자리) → 화살표 → 오른쪽 칸
        <>
          <span className="lp-pane is-app is-quiet">
            <span className="lp-ghost">쌤드롭</span>
            <ArrowRight className="lp-move" size={16} strokeWidth={2.6} />
            <span className="lp-app-name">
              <AppWindow size={11} />
              내 프로그램
            </span>
          </span>
          {me}
        </>
      )}
      {kind === 'float' && (
        <>
          <span className="lp-pane is-app is-full">
            <Presentation size={13} />
            <span>PPT·한글</span>
          </span>
          <span className="lp-float">
            <Pin size={10} />
            쌤드롭
          </span>
        </>
      )}
      {kind === 'full' && (
        <span className="lp-pane is-me is-whole">
          <Maximize2 size={12} />
          <span>쌤드롭</span>
        </span>
      )}
    </span>
  );
}

function Card({
  kind,
  ratio,
  left,
  title,
  sub,
  now,
  onClick,
}: {
  kind: Kind;
  ratio: number;
  left?: string;
  title: string;
  sub: string;
  /** 지금 이 배치로 보고 있음 */
  now?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cls('lp-card', now && 'is-now')}
      aria-current={now || undefined}
      onClick={onClick}
    >
      <Diagram kind={kind} ratio={ratio} left={left} />
      {now && <em className="lp-badge is-now">지금</em>}
      <span className="lp-card-text">
        <b>{title}</b>
        <small>{sub}</small>
      </span>
    </button>
  );
}

/** 쌤드롭 창 폭: 막대 그림 + 이름 */
export function WidthPicker({
  ratio,
  onRatio,
  compact,
}: {
  ratio: number;
  onRatio: (ratio: number) => void;
  /** 좁은 자료창 위쪽 줄용 (그림만) */
  compact?: boolean;
}) {
  return (
    <div className={cls('lp-widths', compact && 'is-compact')} role="group" aria-label="쌤드롭 창 폭">
      {RATIOS.map((r) => (
        <button
          key={r.flag}
          type="button"
          className={cls('lp-width', ratio === r.value && 'is-on')}
          aria-pressed={ratio === r.value}
          title={`${r.label} — ${r.title}`}
          aria-label={`${r.label} (${r.title})`}
          onClick={() => onRatio(r.value)}
        >
          <span className="lp-bar" aria-hidden="true">
            <i style={{ width: `${Math.round(r.value * 100)}%` }} />
          </span>
          {!compact && (
            <span className="lp-width-text">
              <b>{r.label}</b>
              <small>{r.flag === 'narrow' ? '화면의 1/5' : r.flag === 'third' ? '화면의 1/3' : '화면의 1/2'}</small>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** 다른 사이트의 화면 배율은 웹페이지가 바꿀 수 없어서, 직접 줄이는 방법을 안내 (브라우저가 사이트마다 기억함) */
export function ZoomKeys({ os }: { os: OS }) {
  const mod = os === 'mac' ? '⌘' : 'Ctrl';
  return (
    <>
      <kbd>{mod}</kbd>+<kbd>−</kbd>
    </>
  );
}

const STEPS: Record<OS, ReactNode[]> = {
  windows: [
    <>이 쌤드롭 창을 한 번 클릭해요.</>,
    <>
      키보드의 <kbd>⊞ Win</kbd> 키를 누른 채 <kbd>→</kbd>를 눌러요. (왼쪽에 두려면 <kbd>←</kbd>)
    </>,
    <>반대쪽에 창 목록이 나타나면 실습할 프로그램을 클릭해요.</>,
    <>가운데 경계선을 끌면 두 창의 폭을 바꿀 수 있어요.</>,
    <>
      Windows 11: 창 오른쪽 위 <kbd>□</kbd>(최대화) 버튼에 마우스를 올리면 배치 판이 나와요. 좁은 칸을 쌤드롭, 넓은 칸을
      실습 프로그램으로 골라요.
    </>,
  ],
  mac: [
    <>창 왼쪽 위 초록색 버튼에 마우스를 올려요.</>,
    <>‘화면 오른쪽에 타일’(또는 ‘오른쪽 절반’)을 눌러요.</>,
    <>왼쪽에 나타난 창 가운데 실습할 프로그램을 골라요.</>,
    <>
      단축키(macOS 15 이상): <kbd>fn</kbd>+<kbd>control</kbd>+<kbd>→</kbd>
    </>,
  ],
  chromeos: [
    <>
      이 창에서 <kbd>Alt</kbd>+<kbd>]</kbd>를 눌러 오른쪽에 붙여요.
    </>,
    <>
      실습 창으로 가서 <kbd>Alt</kbd>+<kbd>[</kbd>를 눌러 왼쪽에 붙여요.
    </>,
  ],
  other: [<>브라우저 창 크기를 줄여 실습 화면 옆에 놓고 보세요.</>],
};

/** 오른쪽 클릭할 수 있는 진짜 링크 (브라우저 '분할 보기에서 링크 열기' 메뉴가 나오게) */
function SplitLinks({ links }: { links: SplitLink[] }) {
  if (links.length === 0) return null;
  return (
    <span className="lp-links">
      {links.map((l) => (
        <a key={l.url} className="lp-link" href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}>
          <Link2 size={13} />
          {l.title || hostOf(l.url)}
        </a>
      ))}
    </span>
  );
}

/** 브라우저 한 창 나누기 안내: Chrome 분할 보기 · Edge 분할 화면 */
function BrowserSplitGuide({ browser, links }: { browser: BrowserName; links: SplitLink[] }) {
  const version = browserVersion();
  if (browser === 'edge') {
    return (
      <section className="lp-guide">
        <h4>
          Edge 분할 화면 — 한 창을 둘로 나눠요 <em className="lp-tag is-ok">추천</em>
        </h4>
        <ol>
          <li>
            아래 링크를 <b>마우스 오른쪽 버튼</b>으로 눌러 ‘분할 화면’에서 여는 메뉴를 골라요. (또는 오른쪽 위{' '}
            <kbd>⋯</kbd> 메뉴 → <b>분할 화면</b>)
            <SplitLinks links={links} />
          </li>
          <li>나뉜 화면 위쪽의 링크 버튼에서 ‘왼쪽 링크를 오른쪽에 열기’를 켜 두면, 쌤드롭에서 누른 링크가 옆 칸에 열려요.</li>
          <li>가운데 경계선을 끌어 쌤드롭 칸을 좁게 해요.</li>
        </ol>
      </section>
    );
  }
  if (browser === 'chrome' && version >= 145) {
    return (
      <section className="lp-guide">
        <h4>
          Chrome 분할 보기 — 한 창을 둘로 나눠요 <em className="lp-tag is-ok">추천</em>
        </h4>
        <ol>
          <li>
            아래 링크를 <b>마우스 오른쪽 버튼</b>으로 누르고 <b>분할 보기에서 링크 열기</b>를 골라요.
            <SplitLinks links={links} />
          </li>
          <li>가운데 경계선을 끌어 쌤드롭 칸을 좁게 해요.</li>
          <li>다른 링크도 같은 방법으로 — 자료의 링크나 [열기] 버튼을 오른쪽 클릭해도 돼요.</li>
          <li>그만 나누려면 주소창 왼쪽의 분할 보기 아이콘을 눌러요.</li>
        </ol>
        <p className="lp-guide-note">팝업 허용이 필요 없고, 창이 겹치지 않아요. 한글·엑셀 실습은 위의 ‘떠 있는 작은 창’을 써요.</p>
      </section>
    );
  }
  if (browser === 'chrome') {
    return (
      <section className="lp-guide">
        <h4>Chrome 분할 보기 — Chrome을 업데이트하면 쓸 수 있어요</h4>
        <p>
          Chrome 145(2026년 2월) 이상에 있는 기능이에요. 주소창에 <kbd>chrome://settings/help</kbd>를 넣으면 업데이트돼요.
          그동안은 위의 그림 카드를 써 주세요.
        </p>
      </section>
    );
  }
  return (
    <section className="lp-guide">
      <h4>한 창 나누기 — Chrome·Edge에서 쓸 수 있어요</h4>
      <p>이 브라우저에는 한 창 나누기 기능이 없을 수 있어요. 위의 그림 카드를 써 주세요.</p>
    </section>
  );
}

/** 닫아도 바로 다시 들어오기: 앱으로 설치 + 단축키 */
export function QuickReturn({ os, onInstallInMain }: { os: OS; onInstallInMain?: () => void }) {
  const install = useInstall();
  const browser = detectBrowser();
  const mod = os === 'mac' ? '⌘' : 'Ctrl';
  if (onInstallInMain && !install.installed) {
    // 작은 창(팝업)에서는 브라우저가 설치 창을 띄우지 않음 → 원래 탭(큰 화면)에서 설치
    return (
      <div className="lp-return">
        <Download size={15} />
        <span>
          <b>닫아도 바로 다시 들어오기</b> 바탕화면에 쌤드롭 아이콘을 만들어 두면 한 번에 열려요. 설치는{' '}
          <b>큰 화면(원래 탭)</b>에서 해요 — 작은 창에서는 설치 창이 뜨지 않아요.
        </span>
        <button type="button" className="btn btn-sm btn-soft" onClick={onInstallInMain}>
          큰 화면에서 설치
        </button>
      </div>
    );
  }
  if (install.installed) {
    return (
      <p className="lp-return">
        <Download size={15} />
        <span>
          <b>앱으로 열려 있어요 ✅</b> 닫아도 바탕화면·시작 메뉴의 쌤드롭 아이콘으로 바로 다시 들어와요.
        </span>
      </p>
    );
  }
  return (
    <div className="lp-return">
      <Download size={15} />
      <span>
        <b>닫아도 바로 다시 들어오기</b>{' '}
        {install.canPrompt ? (
          <>바탕화면에 쌤드롭 아이콘을 만들어 두면 한 번에 열려요.</>
        ) : browser === 'edge' ? (
          <>
            <kbd>⋯</kbd> 메뉴 → 앱 → ‘이 사이트를 앱으로 설치’로 바탕화면 아이콘을 만들어요.
          </>
        ) : browser === 'chrome' ? (
          <>
            <kbd>⋮</kbd> 메뉴 → ‘앱으로 설치’ 항목으로 바탕화면 아이콘을 만들어요.
          </>
        ) : null}{' '}
        닫은 탭 다시 열기 <kbd>{mod}</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> · 즐겨찾기 <kbd>{mod}</kbd>+<kbd>D</kbd>
      </span>
      {install.canPrompt && (
        <button type="button" className="btn btn-sm btn-soft" onClick={() => void install.prompt()}>
          앱으로 설치
        </button>
      )}
    </div>
  );
}

export function LayoutPicker({
  who,
  practiceUrl,
  links,
  ratio,
  onRatio,
  pipSupported,
  onFloat,
  onSide,
  onHideBar,
  current,
  onFull,
  onInstallInMain,
}: {
  who: 'trainee' | 'admin';
  practiceUrl?: string;
  /** 받은(보낸) 링크, 최근 것부터 — 왼쪽 창에 골라 열기 */
  links: SplitLink[];
  ratio: number;
  onRatio: (ratio: number) => void;
  pipSupported: boolean;
  onFloat: () => void;
  /** url: 왼쪽 창에 열 주소 (null이면 쌤드롭 창만 오른쪽에) */
  onSide: (url: string | null) => void;
  /** 연수생: '화면 나누기' 줄을 접어 두기 */
  onHideBar?: () => void;
  /** 지금 보고 있는 배치 ('지금' 표시) */
  current?: LayoutKind;
  /** 작은 창 안에서: 원래 큰 화면(일반 탭)으로 돌아가기 — 있으면 '큰 화면으로' 카드가 맨 앞에 */
  onFull?: () => void;
  /** 작은 창 안에서: 앱 설치는 원래 탭에 부탁 (작은 창에서는 설치 창이 뜨지 않음) */
  onInstallInMain?: () => void;
}) {
  const [os] = useState(detectOS);
  const [browser] = useState(detectBrowser);
  const [howto, setHowto] = useState(false);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState(false);
  const others = links.filter((l) => l.url !== practiceUrl).slice(0, 6);
  const guideLinks = [...(practiceUrl ? [{ url: practiceUrl, title: `실습 사이트 · ${hostOf(practiceUrl)}` }] : []), ...others].slice(0, 5);

  const openTyped = (e: FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(typed);
    if (!url) {
      setTypedError(true);
      return;
    }
    setTyped('');
    setTypedError(false);
    onSide(url);
  };

  return (
    <div className="lp">
      <p className="lp-caption">
        그림을 누르면 <b>바로 그렇게</b> 놓아요
      </p>
      <div className="lp-cards">
        {onFull && (
          <Card
            kind="full"
            ratio={ratio}
            title="큰 화면으로"
            sub="큰 창으로 크게 · 이 창은 닫혀요"
            now={current === 'full'}
            onClick={onFull}
          />
        )}
        {practiceUrl && (
          <Card
            kind="site"
            ratio={ratio}
            left={hostOf(practiceUrl).replace(/^www\./, '')}
            title="실습 사이트와 나란히"
            sub={`왼쪽에 ${hostOf(practiceUrl)} 창 (없을 때만 새로)`}
            now={current === 'site'}
            onClick={() => onSide(practiceUrl)}
          />
        )}
        <Card
          kind="right"
          ratio={ratio}
          title="오른쪽에 붙이기"
          sub={who === 'admin' ? '쌤드롭만 오른쪽으로 · 왼쪽엔 PPT' : '쌤드롭만 오른쪽으로 · 왼쪽엔 한글·엑셀'}
          now={current === 'right'}
          onClick={() => onSide(null)}
        />
        {pipSupported && (
          <Card
            kind="float"
            ratio={ratio}
            title="떠 있는 작은 창"
            sub="늘 맨 위 · 작게 숨기기"
            now={current === 'float'}
            onClick={onFloat}
          />
        )}
      </div>

      <div className="lp-row">
        <span className="lp-label">
          쌤드롭 창 폭 <small>나란히·붙이기에 적용</small>
        </span>
        <WidthPicker ratio={ratio} onRatio={onRatio} />
      </div>

      <div className="lp-row is-sites">
        <span className="lp-label">다른 사이트와 나란히</span>
        <div className="lp-sites">
          {others.map((l) => (
            <button key={l.url} type="button" className="lp-site" onClick={() => onSide(l.url)} title={l.url}>
              <Link2 size={13} />
              {l.title || hostOf(l.url)}
            </button>
          ))}
          <form className="lp-url" onSubmit={openTyped}>
            <input
              className="input"
              value={typed}
              inputMode="url"
              placeholder="주소 (예: padlet.com)"
              aria-label="왼쪽 창에 열 사이트 주소"
              aria-invalid={typedError}
              onChange={(e) => {
                setTyped(e.target.value);
                setTypedError(false);
              }}
            />
            <button type="submit" className="btn btn-sm" disabled={!typed.trim()}>
              왼쪽에 열기
            </button>
          </form>
        </div>
        {typedError && <p className="lp-error">주소를 다시 확인해 주세요. (예: padlet.com)</p>}
      </div>

      {/* 여기부터는 쌤드롭이 대신 해 줄 수 없어 '순서만 알려 주는' 안내 */}
      <div className={cls('lp-howto', howto && 'is-open')}>
        <button type="button" className="lp-howto-head" aria-expanded={howto} onClick={() => setHowto(!howto)}>
          <BookOpen size={16} />
          <span className="lp-howto-text">
            <b>
              직접 나누는 방법 <em className="lp-tag">안내</em>
            </b>
            <small>
              {browser === 'edge' ? 'Edge 분할 화면' : 'Chrome 분할 보기'} · 키보드 단축키 · 사이트가 잘려 보일 때 — 눌러서
              순서 보기
            </small>
          </span>
          {howto ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {howto && (
          <div className="lp-howto-body">
            <p className="lp-howto-lead">
              아래는 쌤드롭이 대신 해 줄 수 없어서 <b>순서만 알려 드리는</b> 방법이에요. 따라 하면 돼요.
            </p>
            {onFull && (
              <p className="lp-guide-warn">
                <span>
                  지금 보는 창은 <b>탭이 없는 작은 창</b>이라 여기서는 한 창 나누기를 할 수 없어요. 큰 화면(일반 탭)으로 돌아간
                  뒤 그 탭에서 해요.
                </span>
                <button type="button" className="btn btn-sm" onClick={onFull}>
                  <Maximize2 size={14} />
                  큰 화면으로
                </button>
              </p>
            )}
            <BrowserSplitGuide browser={browser} links={guideLinks} />
            <section className="lp-guide">
              <h4>키보드로 직접 나누기 (창 두 개)</h4>
              <ol>
                {STEPS[os].map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </section>
            <section className="lp-guide">
              <h4>왼쪽 사이트가 잘려 보이면</h4>
              <p>
                그 창을 한 번 누르고 <ZoomKeys os={os} />를 눌러 화면 배율을 80~90%로 줄여요. 브라우저가 사이트마다 배율을
                기억해서 다음에도 그대로 열려요. (원래대로: <kbd>{os === 'mac' ? '⌘' : 'Ctrl'}</kbd>+<kbd>0</kbd>)
              </p>
            </section>
          </div>
        )}
      </div>

      <QuickReturn os={os} onInstallInMain={onInstallInMain} />

      {onHideBar && (
        <div className="lp-foot">
          <button type="button" className="link-btn" onClick={onHideBar}>
            이 줄 접어 두기
          </button>
        </div>
      )}
    </div>
  );
}
