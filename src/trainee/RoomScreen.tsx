import { Archive, Bell, BellOff, FolderDown, LogOut, WifiOff } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TraineeMe } from '../../shared/types';
import { type LayoutKind, LayoutPicker } from '../components/LayoutPicker';
import { InstallAsk } from '../components/InstallAsk';
import { DeskPractice } from '../components/DeskBar';
import { DesktopAppButton } from '../components/DesktopApp';
import { isDesk, useDeskBadge, useDeskState } from '../lib/desk';
import { NoticeBoard } from '../components/NoticeBoard';
import { FoldButton, PipMenu, PipMini, useSinceFold } from '../components/PipMini';
import { ConnBadge, PinnedBar, Timeline } from '../components/Timeline';
import { useToast } from '../components/Toaster';
import { ConfirmButton, Logo } from '../components/ui';
import { cls, hostOf, itemLabel } from '../lib/format';
import { askInstallInMain, useLeaveGuard } from '../lib/install';
import { isMobile } from '../lib/platform';
import { type EndReason, useRoomFeed } from '../lib/realtime';
import { playChime, type SoundState, useSound } from '../lib/sound';
import { useUnreadTitle } from '../lib/useUnreadTitle';
import { type SideOpen, SideOpenProvider, ViewProvider } from '../lib/view';
import { LinkPushPopup } from './LinkPush';
import { SendDock } from './SendDock';
import {
  isPanelView,
  loadRatio,
  markMainWindow,
  normalizeUrl,
  openMainWindow,
  openPractice,
  placeWindow,
  practiceKept,
  saveRatio,
  SPLIT_MESSAGE,
  splitRects,
  startSplit,
  usePanelParams,
} from './split';
import { PanelBar, PipPlaceholder, SplitBar } from './SplitBar';
import { useMovableView } from './usePip';
import { useHandOff } from './useHandOff';
import { HandOffCover } from '../components/HandOffCover';

/** 내려받기 창은 누를 때만 불러옴 (연수생 화면을 가볍게) */
const ExportDialog = lazy(() => import('../components/ExportDialog'));

export function RoomScreen({
  me,
  onLeave,
  onEnded,
}: {
  me: TraineeMe;
  onLeave: () => void;
  onEnded: (reason: EndReason) => void;
}) {
  const feed = useRoomFeed(me.room.id, 'trainee');
  const room = feed.room ?? me.room;
  const archived = !!room.archived;
  const authLost = useCallback(() => onEnded('unauthorized'), [onEnded]);
  const pinned = useMemo(() => feed.items.filter((i) => i.pinned), [feed.items]);
  /** 받은 링크 (최근 것부터, 같은 주소는 한 번) — '나란히 열기 ▾'에서 왼쪽에 골라 열기 */
  const links = useMemo(() => {
    const seen = new Set<string>();
    const out: { url: string; title?: string }[] = [];
    for (const i of [...feed.items].reverse()) {
      if (i.kind !== 'link' || !i.url || seen.has(i.url)) continue;
      seen.add(i.url);
      out.push({ url: i.url, title: i.title });
    }
    return out;
  }, [feed.items]);
  const toast = useToast();
  const [mobile] = useState(isMobile);
  const [showExport, setShowExport] = useState(false);

  // 나란히 열기로 연 자료창(오른쪽)인지, 그때 받은 자리·주소
  const [panelMode] = useState(isPanelView);
  const panel = usePanelParams(panelMode);
  // 🖥 사이드바 프로그램 안: 자료창처럼 촘촘하게, 창 나누기 대신 '실습 사이트 열기'(기본 브라우저)
  const [deskMode] = useState(isDesk);
  const deskState = useDeskState();
  useDeskBadge(deskState, feed.items, itemLabel, '새 자료');
  const [blocked, setBlocked] = useState(!!panel.b);
  /** 실습 창이 이미 있어 새로 열지 않았다는 안내 (0: 없음 · 바뀔 때마다 안내를 다시 보여 줌) */
  const [kept, setKept] = useState(() => (panel.k ? Date.now() : 0));
  // 원래 탭에서 '나란히'를 다시 누르면 이 창은 새로 고치지 않고 정보만 바뀜
  useEffect(() => {
    setBlocked(!!panel.b);
    setKept(panel.k ? Date.now() : 0);
  }, [panel]);
  const [ratio, setRatio] = useState(loadRatio);
  const changeRatio = useCallback((r: number) => {
    setRatio(r);
    saveRatio(r);
  }, []);

  const baseTitle = `${panelMode ? '자료창 · ' : ''}${room.name} · 쌤드롭`;
  useUnreadTitle(feed.items, feed.loaded, baseTitle, '새 자료');

  // 화면 묶음: 평소에는 이 탭에, '위에 띄우기'를 누르면 작은 창으로 옮겨 다님 (접으면 작은 막대)
  const { host, attachHome, pip, view } = useMovableView(baseTitle, 360);
  const viewRef = useRef(view);
  viewRef.current = view;
  const foldedRef = useRef(pip.folded);
  foldedRef.current = pip.folded;
  const fresh = useSinceFold(pip.folded, feed.items);
  const noticeAtFold = useRef<number | undefined>(undefined);
  if (!pip.folded) noticeAtFold.current = feed.notice?.updatedAt;
  const noticeChanged = pip.folded && feed.notice?.updatedAt !== noticeAtFold.current;
  const fold = () => {
    if (!pip.fold()) toast('이 브라우저에서는 접을 수 없어요. 창 모서리를 끌어 작게 줄여 보세요.', 'info');
  };

  const pipOpen = pip.open;
  const openPip = useCallback(async () => {
    if (!(await pipOpen())) {
      toast('작은 창을 띄우지 못했어요. 브라우저를 최신 버전으로 업데이트하거나 ‘나란히 열기’를 써 보세요.', 'error');
    }
  }, [pipOpen, toast]);

  // ◧ 나란히 열기 (이 탭에서): 자료창을 새로 열었으면 알림음은 그 창이 맡음
  const panelWin = useRef<Window | null>(null);
  const panelOpen = () => !!panelWin.current && !panelWin.current.closed;
  // 자료창을 띄우면 이 큰 화면은 스스로 닫음 (쌤드롭 창은 하나만 — useHandOff)
  const hand = useHandOff();
  const handOff = hand.handOff;
  const split = useCallback(
    (url: string | null) => {
      const { result, panel: opened } = startSplit(url, ratio);
      if (opened) panelWin.current = opened;
      toast(
        SPLIT_MESSAGE[result],
        result === 'blocked' ? 'error' : result === 'panel-only' || result === 'kept' ? 'info' : 'success',
      );
      if (opened && result !== 'blocked' && !panelMode) handOff(opened, result === 'both');
    },
    [ratio, toast, handOff, panelMode],
  );

  // 자료창 안: 처음 열릴 때 오른쪽 자리에 맞추고, 링크는 왼쪽 창에 엶
  const practiceUrl = panelMode ? (panel.u ?? room.practiceUrl) : room.practiceUrl;
  const placePanel = useCallback(() => {
    placeWindow(window, splitRects(ratio).panel);
  }, [ratio]);
  useEffect(() => {
    if (!panelMode) return;
    const first = () => placeWindow(window, panel.s ?? splitRects(ratio).panel);
    first();
    const again = window.setTimeout(first, 400);
    return () => window.clearTimeout(again);
    // 처음 한 번만
  }, []);
  const openLeft = useCallback(
    /** 실습 창은 하나만: 이미 있으면 그 창을 다시 맞추고, 옮길 수 없는 사이트면 안내만 (force: [새로 열기]) */
    (url: string, force = false) => {
      const left = openPractice(url, splitRects(ratio).practice, force);
      setBlocked(left === 'blocked');
      setKept(left === 'kept' ? Date.now() : 0);
      if (left === 'blocked') toast(SPLIT_MESSAGE.blocked, 'error');
      else if (left === 'arranged') toast('열려 있던 실습 창을 왼쪽 자리에 다시 맞췄어요.', 'success');
    },
    [ratio, toast],
  );
  /** 자료창 안에서 폭 바꾸기: 이 창은 바로 그 폭으로 (왼쪽 창은 다른 사이트라 직접 못 옮김) */
  const panelRatio = useCallback(
    (r: number) => {
      changeRatio(r);
      placeWindow(window, splitRects(r).panel);
      toast(
        practiceUrl && !practiceKept(practiceUrl)
          ? `자료창 폭을 바꿨어요. 왼쪽 창도 맞추려면 [실습 사이트 열기]를 눌러요 (${hostOf(practiceUrl)}가 다시 열려요).`
          : '자료창 폭을 바꿨어요. 왼쪽 창은 가장자리를 끌어 맞춰 주세요.',
      );
    },
    [changeRatio, practiceUrl, toast],
  );

  // 자료창 안의 [화면 배치 ▾]: 지금 배치 표시 + 다른 배치로 바꾸기
  const [layoutNow, setLayoutNow] = useState<LayoutKind>(panel.u ? 'site' : 'right');
  useEffect(() => setLayoutNow(panel.u ? 'site' : 'right'), [panel]);
  const panelSide = (url: string | null) => {
    if (url) {
      openLeft(url);
      setLayoutNow('site');
    } else {
      toast('이 창을 오른쪽에 붙였어요. 왼쪽에는 한글·엑셀 등 실습할 프로그램을 놓으세요.');
      setLayoutNow('right');
    }
    placePanel();
  };
  /** 큰 화면으로: 원래 탭(없으면 새 탭)에서 연수방을 크게 보고 이 작은 창은 닫음 */
  const leaving = useRef(false);
  const goFull = () => {
    if (!openMainWindow('trainee', '/')) {
      toast(SPLIT_MESSAGE.blocked, 'error');
      return;
    }
    leaving.current = true;
    window.close();
  };
  useEffect(() => {
    if (!panelMode) markMainWindow('trainee');
  }, [panelMode]);
  /** 앱 설치: 작은 창(팝업)에서는 설치 창이 뜨지 않아 원래 탭에 설치 안내를 띄우고 그 탭을 앞으로 */
  const installInMain = () => {
    askInstallInMain();
    if (openMainWindow('trainee', '/')) toast('큰 화면에 설치 단추를 띄웠어요.');
    else toast(SPLIT_MESSAGE.blocked, 'error');
  };

  const side = useMemo<SideOpen | null>(() => {
    if (mobile || pip.win || deskMode) return null;
    if (panelMode) return { open: openLeft, inPanel: true };
    return { open: (url) => split(normalizeUrl(url)), inPanel: false };
  }, [mobile, pip.win, panelMode, deskMode, openLeft, split]);

  const sound = useSound();
  const soundOn = sound.state === 'on';
  /** 지금 자료 화면을 보고 있거나, 따로 연 자료창이 대신 알려 주면 소리를 내지 않음 (접어 두었으면 알림) */
  const quiet = () => {
    if (foldedRef.current) return false;
    const doc = viewRef.current.document;
    return (!doc.hidden && doc.hasFocus()) || panelOpen();
  };

  // 다른 창을 보고 있을 때(화면 나누기 등) 새 자료가 오면 알림음
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!feed.loaded) return;
    if (!seen.current) {
      seen.current = new Set(feed.items.map((i) => i.id));
      return;
    }
    let added = false;
    for (const item of feed.items) {
      if (!seen.current.has(item.id)) {
        seen.current.add(item.id);
        added = true;
      }
    }
    if (added && soundOn && !quiet()) playChime('item');
  }, [feed.items, feed.loaded, soundOn]);

  // 안내판이 바뀌면 (다른 창을 보고 있을 때) 알림음
  const noticeAt = feed.notice?.updatedAt;
  const lastNotice = useRef<number | undefined | null>(null);
  useEffect(() => {
    if (!feed.loaded) return;
    if (lastNotice.current === null) {
      lastNotice.current = noticeAt;
      return;
    }
    if (noticeAt && noticeAt !== lastNotice.current && soundOn && !quiet()) playChime('item');
    lastNotice.current = noticeAt;
  }, [noticeAt, feed.loaded, soundOn]);

  // 링크 열기 알림: 소리는 항상(자료창을 따로 열었으면 그 창에서), 다른 탭을 보고 있으면 탭 제목도 바꿔 알림
  const push = feed.push;
  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  useEffect(() => {
    if (!push) return;
    if (soundOnRef.current && !panelOpen()) playChime('push');
    if (document.hidden) document.title = `🔔 링크를 열어 주세요 · ${baseTitle}`;
    return () => {
      if (document.title.startsWith('🔔')) document.title = baseTitle;
    };
  }, [push, baseTitle]);

  useEffect(() => {
    if (feed.ended) onEnded(feed.ended);
  }, [feed.ended, onEnded]);

  // 실수로 탭을 닫으려 하면 한 번 물어봄 (자료창을 따로 열어 두었으면 이 탭은 닫아도 되니 묻지 않음)
  const guard = useCallback(() => !leaving.current && !panelOpen(), []);
  useLeaveGuard(guard);

  const body = (
    <ViewProvider value={view}>
      <SideOpenProvider value={side}>
        <div className={cls(
            'app trainee',
            pip.win && 'in-pip',
            pip.folded && 'is-folded',
            (panelMode || deskMode) && 'in-panel',
            deskMode && 'in-desk',
          )}>
          {pip.folded && (
            <PipMini
              title={room.name}
              count={fresh.length}
              countLabel="새 자료"
              latest={
                fresh.length > 0
                  ? itemLabel(fresh[fresh.length - 1]!)
                  : noticeChanged
                    ? '📢 안내판이 바뀌었어요'
                    : undefined
              }
              onUnfold={pip.unfold}
            />
          )}
          <header className="topbar">
            <div className="topbar-inner">
              <Logo size={26} withName={false} />
              <div className="topbar-title">
                <strong>{room.name}</strong>
                <span>{me.me.nickname}님</span>
              </div>
              <ConnBadge conn={feed.conn} online={feed.online} />
              {!pip.win && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="자료 모두 받기"
                  title="자료 모두 받기 — 파일·글·링크를 ZIP 하나로 (인터넷 없이 여는 자료 페이지 포함)"
                  onClick={() => setShowExport(true)}
                >
                  <FolderDown size={18} />
                </button>
              )}
              {!pip.win && !panelMode && <DesktopAppButton />}
              <SoundButton state={sound.state} onToggle={sound.toggle} />
              {pip.win ? (
                <>
                  <FoldButton onFold={fold} withLabel />
                  <PipMenu textScale={pip.textScale} onTextScale={pip.setTextScale} onReturn={pip.close} />
                </>
              ) : (
                <ConfirmButton className="icon-btn" title="연수방 나가기" confirmLabel="나가기?" onConfirm={onLeave}>
                  <LogOut size={18} />
                </ConfirmButton>
              )}
            </div>
            <div className="topbar-sub">
              {archived ? (
                <div className="notice archived-notice" role="status">
                  <Archive size={15} />
                  연수가 끝나 보관된 연수방이에요. 자료 보기·받기만 할 수 있어요.
                </div>
              ) : deskMode ? (
                practiceUrl && <DeskPractice url={practiceUrl} />
              ) : panelMode ? (
                !pip.win && (
                  <PanelBar
                    practiceUrl={practiceUrl}
                    blocked={blocked}
                    kept={kept}
                    onReopen={() => practiceUrl && openLeft(practiceUrl, true)}
                    onDismissKept={() => setKept(0)}
                    onOpenPractice={() => practiceUrl && openLeft(practiceUrl)}
                    onPlace={placePanel}
                    ratio={ratio}
                    onRatio={panelRatio}
                    picker={(close) => (
                      <LayoutPicker
                        who="trainee"
                        practiceUrl={practiceUrl}
                        links={links}
                        ratio={ratio}
                        onRatio={panelRatio}
                        pipSupported={pip.supported}
                        current={layoutNow}
                        onFull={goFull}
                        onInstallInMain={installInMain}
                        onFloat={() => {
                          close();
                          void openPip();
                        }}
                        onSide={(url) => {
                          close();
                          panelSide(url);
                        }}
                      />
                    )}
                  />
                )
              ) : (
                !mobile &&
                !pip.win && (
                  <SplitBar
                    practiceUrl={practiceUrl}
                    links={links}
                    ratio={ratio}
                    onRatio={changeRatio}
                    onSplit={split}
                    pipSupported={pip.supported}
                    onPip={() => void openPip()}
                  />
                )
              )}
              <NoticeBoard notice={feed.notice} />
              <PinnedBar items={pinned} />
            </div>
          </header>

          {feed.conn === 'reconnecting' && (
            <div className="conn-banner" role="status">
              <WifiOff size={15} />
              연결이 끊겨 다시 연결하는 중이에요. 그동안 온 자료도 곧 보여요.
            </div>
          )}

          <main className="feed">
            <Timeline
              items={feed.items}
              roomId={room.id}
              loaded={feed.loaded}
              follow="near"
              empty={
                <>
                  <strong>아직 받은 자료가 없어요</strong>
                  <span>강사님이 자료를 보내면 여기에 바로 나타나요.</span>
                </>
              }
            />
          </main>

          {showExport && (
            <Suspense fallback={null}>
              <ExportDialog
                roomId={room.id}
                roomName={room.name}
                items={feed.items}
                notice={feed.notice}
                onClose={() => setShowExport(false)}
              />
            </Suspense>
          )}

          {push && <LinkPushPopup push={push} onClose={feed.clearPush} onLeft={panelMode ? (url) => openLeft(url) : undefined} />}
          <InstallAsk active={!panelMode && !deskMode} />

          {!archived && (
            <SendDock
              roomId={room.id}
              subs={feed.subs}
              onSent={feed.upsertSub}
              onRemoved={feed.removeSub}
              onAuthLost={authLost}
            />
          )}
        </div>
      </SideOpenProvider>
    </ViewProvider>
  );

  return (
    <>
      <div ref={attachHome} className="room-home" />
      {pip.win && <PipPlaceholder roomName={room.name} onReturn={pip.close} />}
      {createPortal(body, host)}
      <HandOffCover state={hand.state} reason={hand.reason} who="trainee" onBack={hand.takeBack} />
    </>
  );
}

const SOUND_TITLE: Record<SoundState, string> = {
  on: '알림음 켜짐 — 다른 창을 보고 있을 때 새 자료가 오면 소리로 알려요 (누르면 끔)',
  off: '알림음 꺼짐 (누르면 켬)',
  blocked: '알림음을 쓰려면 이 화면을 한 번 눌러 주세요',
};

function SoundButton({ state, onToggle }: { state: SoundState; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={cls('icon-btn sound-btn', `is-${state}`)}
      aria-label={state === 'on' ? '알림음 끄기' : '알림음 켜기'}
      aria-pressed={state !== 'off'}
      title={SOUND_TITLE[state]}
      onClick={onToggle}
    >
      {state === 'off' ? <BellOff size={18} /> : <Bell size={18} />}
    </button>
  );
}
