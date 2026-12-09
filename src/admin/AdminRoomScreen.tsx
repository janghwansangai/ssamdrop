import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Expand,
  FolderDown,
  Megaphone,
  PanelRight,
  PictureInPicture2,
  Settings,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdminOverview, Item, ItemPatch, NewItemInput, RoomInfo, Submission } from '../../shared/types';
import type { ItemActions, ItemEdit } from '../components/ItemCard';
import { NoticeEditor } from '../components/NoticeBoard';
import { type LayoutKind, LayoutPicker, type SplitLink } from '../components/LayoutPicker';
import { FoldButton, PipMenu, PipMini, useSinceFold } from '../components/PipMini';
import { PinnedBar, Timeline } from '../components/Timeline';
import { useToast } from '../components/Toaster';
import { api, errorMessage, isUnauthorized } from '../lib/api';
import { useRoomFeed } from '../lib/realtime';
import { cls, hostOf } from '../lib/format';
import { askInstallInMain, useLeaveGuard } from '../lib/install';
import { ViewProvider } from '../lib/view';
import { useDockHeight } from '../lib/useDockHeight';
import { useUnreadTitle } from '../lib/useUnreadTitle';
import { type UploadedInput, useUploads, useWindowFileDrop } from '../lib/useUploads';
import { UploadList } from '../components/UploadList';
import { InstallAsk } from '../components/InstallAsk';
import { DesktopAppButton } from '../components/DesktopApp';
import { isDesk, useDeskBadge, useDeskState } from '../lib/desk';
import { Composer } from './Composer';
import { InboxButton, InboxDrawer } from './Inbox';
import { JoinInfo, MembersButton, QueuePanel, RoomSettings } from './panels';
import {
  isPanelView,
  loadRatio,
  markMainWindow,
  openMainWindow,
  openPractice,
  placeWindow,
  practiceKept,
  saveRatio,
  SPLIT_MESSAGE,
  type SplitResult,
  splitRects,
  startSplit,
  usePanelParams,
} from '../trainee/split';
import { PanelBar } from '../trainee/SplitBar';
import { useHandOff } from '../trainee/useHandOff';
import { HandOffCover } from '../components/HandOffCover';
import { useMovableView } from '../trainee/usePip';

/** 강사 '작게 보기 → 오른쪽에 나란히' 결과 안내 */
const SIDE_MESSAGE: Record<SplitResult, string> = {
  both: '오른쪽에 강사 화면, 왼쪽에 실습 사이트를 열었어요.',
  panel: '강사 화면을 오른쪽 작은 창으로 열었어요. 왼쪽에는 PPT·실습 프로그램을 놓으세요.',
  'panel-only': SPLIT_MESSAGE['panel-only'],
  kept: '강사 화면을 오른쪽에 맞췄어요. 실습 창은 이미 열려 있어서 새로 열지 않았어요 — 작은 창의 안내를 봐 주세요.',
  blocked: SPLIT_MESSAGE.blocked,
};

const ExportDialog = lazy(() => import('../components/ExportDialog'));

const SUB_KIND: Record<Submission['kind'], string> = { text: '글', link: '링크', image: '사진', video: '동영상', file: '파일' };

const URL_ONLY = /^https?:\/\/\S+$/i;

export function AdminRoomScreen({
  roomId,
  navigate,
  onAuthLost,
}: {
  roomId: string;
  navigate: (to: string) => void;
  onAuthLost: () => void;
}) {
  const toast = useToast();
  const feed = useRoomFeed(roomId, 'admin');
  const { upsert, remove, upsertSub, removeSub } = feed;
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [queueMode, setQueueMode] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [editingNotice, setEditingNotice] = useState(false);
  const [showCompact, setShowCompact] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [ratio, setRatio] = useState(loadRatio);
  const dock = useRef<HTMLDivElement>(null);

  // 작게 보기: '나란히'로 연 오른쪽 강사 창인지, 그때 받은 자리·주소
  const [panelMode] = useState(isPanelView);
  const panel = usePanelParams(panelMode);
  // 🖥 사이드바 프로그램 안: 작은 창처럼 촘촘하게, 창 나누기 기능은 숨김
  const [deskMode] = useState(isDesk);
  const deskState = useDeskState();
  const [blocked, setBlocked] = useState(!!panel.b);
  /** 실습 창이 이미 있어 새로 열지 않았다는 안내 (0: 없음 · 바뀔 때마다 안내를 다시 보여 줌) */
  const [kept, setKept] = useState(() => (panel.k ? Date.now() : 0));
  // 원래 탭에서 '나란히'를 다시 누르면 이 창은 새로 고치지 않고 정보만 바뀜
  useEffect(() => {
    setBlocked(!!panel.b);
    setKept(panel.k ? Date.now() : 0);
  }, [panel]);

  const title = `${panelMode ? '강사 작은 창 · ' : ''}${room?.name ?? '연수방'} · 쌤드롭 강사`;
  // 화면 묶음: 평소에는 이 탭에, '위에 띄우기'를 누르면 작은 창으로 (접으면 작은 막대)
  const { host, attachHome, pip, view } = useMovableView(title, 400);
  useDockHeight(dock, view);
  const queueModeRef = useRef(queueMode);
  queueModeRef.current = queueMode;

  const createFromUpload = useCallback(
    async (input: UploadedInput, hidden: boolean) => {
      const body: NewItemInput = { ...input, hidden };
      const { item } = await api<{ item: Item }>(`/api/rooms/${roomId}/items`, { method: 'POST', body });
      upsert(item);
    },
    [roomId, upsert],
  );
  const uploads = useUploads({ apiBase: `/api/rooms/${roomId}`, create: createFromUpload, onAuthLost });
  const { add: addFiles } = uploads;
  // 파일을 화면 아무 곳에나 끌어다 놓으면 올리기
  const dragging = useWindowFileDrop((files) => addFiles(files, queueModeRef.current), true, view);

  const sent = useMemo(() => feed.items.filter((i) => !i.hidden), [feed.items]);
  const queued = useMemo(() => feed.items.filter((i) => i.hidden), [feed.items]);
  const pinned = useMemo(() => sent.filter((i) => i.pinned), [sent]);
  const liveItemIds = useMemo(() => new Set(feed.items.map((i) => i.id)), [feed.items]);
  /** 보낸 링크 (최근 것부터) — 화면 배치에서 왼쪽 창에 골라 열기 */
  const links = useMemo(() => {
    const seen = new Set<string>();
    const out: SplitLink[] = [];
    for (const i of [...sent].reverse()) {
      if (i.kind !== 'link' || !i.url || seen.has(i.url)) continue;
      seen.add(i.url);
      out.push({ url: i.url, title: i.title });
    }
    return out;
  }, [sent]);
  const unreadSubs = useMemo(() => feed.subs.filter((s) => !s.read).length, [feed.subs]);

  const fail = useCallback(
    (e: unknown) => {
      if (isUnauthorized(e)) onAuthLost();
      else toast(errorMessage(e), 'error');
    },
    [onAuthLost, toast],
  );

  // 연수방 정보(이름·입장코드)
  useEffect(() => {
    api<AdminOverview>('/api/admin/rooms')
      .then((d) => {
        const found = d.rooms.find((r) => r.id === roomId);
        if (found) setRoom(found);
        else {
          toast('연수방을 찾을 수 없어요.', 'error');
          navigate('/admin');
        }
      })
      .catch(fail);
  }, [roomId, navigate, toast, fail]);

  // 다른 탭을 보고 있을 때 연수생이 보내면 탭 제목에 표시
  useUnreadTitle(feed.subs, feed.subsLoaded, room ? title : '쌤드롭 강사', '새 제출');

  const restore = useCallback(async () => {
    try {
      const res = await api<{ room: RoomInfo; sameCode: boolean }>(`/api/admin/rooms/${roomId}/restore`, {
        method: 'POST',
      });
      setRoom(res.room);
      toast(`다시 열었어요. 입장코드 ${res.room.code}${res.sameCode ? ' 그대로예요.' : '를 새로 받았어요.'}`, 'success');
    } catch (e) {
      fail(e);
    }
  }, [roomId, toast, fail]);

  useEffect(() => {
    if (feed.ended === 'unauthorized') onAuthLost();
    else if (feed.ended === 'room_closed') navigate('/admin');
  }, [feed.ended, onAuthLost, navigate]);


  const post = useCallback(
    async (input: NewItemInput) => {
      try {
        const { item } = await api<{ item: Item }>(`/api/rooms/${roomId}/items`, { method: 'POST', body: input });
        upsert(item);
        if (input.hidden) toast('보낼 준비에 넣었어요.', 'success');
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [roomId, upsert, toast, fail],
  );

  const sendText = useCallback(
    (raw: string) => {
      const text = raw.trim();
      return post(
        URL_ONLY.test(text) ? { kind: 'link', url: text, hidden: queueMode } : { kind: 'text', text, hidden: queueMode },
      );
    },
    [post, queueMode],
  );

  const sendDivider = useCallback(
    (title: string) => post({ kind: 'divider', title: title.trim() || undefined, hidden: queueMode }),
    [post, queueMode],
  );

  const patchItem = useCallback(
    async (item: Item, patch: ItemPatch): Promise<boolean> => {
      try {
        const res = await api<{ item: Item }>(`/api/rooms/${roomId}/items/${item.id}`, { method: 'PATCH', body: patch });
        upsert(res.item);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [roomId, upsert, fail],
  );

  const pushItem = useCallback(
    async (item: Item) => {
      try {
        await api(`/api/rooms/${roomId}/items/${item.id}/push`, { method: 'POST' });
        toast(
          feed.online > 0
            ? `연수생 ${feed.online}명의 화면에 ‘링크 열기’ 알림을 띄웠어요.`
            : '지금 접속한 연수생이 없어요. 들어오면 링크 카드를 눌러 열 수 있어요.',
          feed.online > 0 ? 'success' : 'info',
        );
      } catch (e) {
        fail(e);
      }
    },
    [roomId, feed.online, toast, fail],
  );

  const deleteItem = useCallback(
    async (item: Item) => {
      try {
        await api(`/api/rooms/${roomId}/items/${item.id}`, { method: 'DELETE' });
        remove(item.id);
      } catch (e) {
        fail(e);
      }
    },
    [roomId, remove, fail],
  );

  const markRead = useCallback(
    async (ids: string[]) => {
      // 바로 '확인함'으로 보이게 하고, 서버에도 알림 (실패하면 다시 연결할 때 원래대로)
      const wanted = new Set(ids);
      for (const sub of feed.subs) if (wanted.has(sub.id) && !sub.read) upsertSub({ ...sub, read: true });
      try {
        await api(`/api/rooms/${roomId}/subs/read`, { method: 'POST', body: { ids } });
      } catch (e) {
        if (isUnauthorized(e)) onAuthLost();
      }
    },
    [roomId, feed.subs, upsertSub, onAuthLost],
  );

  const shareSub = useCallback(
    async (sub: Submission, showName: boolean) => {
      try {
        const res = await api<{ item: Item; sub: Submission }>(`/api/rooms/${roomId}/subs/${sub.id}/share`, {
          method: 'POST',
          body: { showName },
        });
        upsert(res.item);
        upsertSub(res.sub);
        toast(showName ? `${sub.nickname}님 이름으로 모두에게 공유했어요.` : '이름 없이 모두에게 공유했어요.', 'success');
      } catch (e) {
        fail(e);
      }
    },
    [roomId, upsert, upsertSub, toast, fail],
  );

  const deleteSub = useCallback(
    async (sub: Submission) => {
      try {
        await api(`/api/rooms/${roomId}/subs/${sub.id}`, { method: 'DELETE' });
        removeSub(sub.id);
      } catch (e) {
        fail(e);
      }
    },
    [roomId, removeSub, fail],
  );

  const closeInbox = useCallback(() => setShowInbox(false), []);

  // ───────── 작게 보기 (화면이 하나일 때) ─────────

  const changeRatio = (r: number) => {
    setRatio(r);
    saveRatio(r);
  };

  const pipOpen = pip.open;
  const openPip = async () => {
    setShowCompact(false);
    if (!(await pipOpen())) {
      toast('작은 창을 띄우지 못했어요. Chrome·Edge 최신 버전에서 해 보거나 ‘오른쪽에 나란히’를 써 보세요.', 'error');
    }
  };

  // 작은 창을 띄우면 이 큰 화면은 스스로 닫음 (쌤드롭 창은 하나만 — useHandOff)
  const hand = useHandOff();
  const openSide = (url: string | null) => {
    const { result, panel: opened } = startSplit(url, ratio, `/admin/r/${roomId}`);
    toast(
      SIDE_MESSAGE[result],
      result === 'blocked' ? 'error' : result === 'panel-only' || result === 'kept' ? 'info' : 'success',
    );
    if (result === 'blocked') return;
    setShowCompact(false);
    if (opened && !panelMode) hand.handOff(opened, result === 'both');
  };

  const fold = () => {
    if (!pip.fold()) toast('이 브라우저에서는 접을 수 없어요. 창 모서리를 끌어 작게 줄여 보세요.', 'info');
  };
  const newSubs = useSinceFold(pip.folded, feed.subs);
  useDeskBadge(deskState, feed.subs, (s) => `${s.nickname}님 · ${SUB_KIND[s.kind]}`, '새 제출');
  const lastSub = newSubs[newSubs.length - 1];

  // 오른쪽에 나란히 연 강사 창: 처음 열릴 때 자리 맞추기, 실습 사이트는 왼쪽 창에
  const practiceUrl = panelMode ? (panel.u ?? room?.practiceUrl) : room?.practiceUrl;
  const placePanel = useCallback(() => {
    placeWindow(window, splitRects(ratio).panel);
  }, [ratio]);
  useEffect(() => {
    if (!panelMode) return;
    const first = () => placeWindow(window, panel.s ?? splitRects(loadRatio()).panel);
    first();
    const again = window.setTimeout(first, 400);
    return () => window.clearTimeout(again);
    // 처음 한 번만
  }, []);
  /** 작은 창 안에서 폭 바꾸기: 이 창은 바로 그 폭으로 (왼쪽 창은 다른 사이트라 직접 못 옮김) */
  const panelRatio = (r: number) => {
    changeRatio(r);
    placeWindow(window, splitRects(r).panel);
    toast(
      practiceUrl && !practiceKept(practiceUrl)
        ? `작은 창 폭을 바꿨어요. 왼쪽 창도 맞추려면 [실습 사이트 열기]를 눌러요 (${hostOf(practiceUrl)}가 다시 열려요).`
        : '작은 창 폭을 바꿨어요. 왼쪽 창은 가장자리를 끌어 맞춰 주세요.',
    );
  };
  // 작은 창 안의 [화면 배치 ▾]: 지금 배치 표시 + 다른 배치로 바꾸기
  const [layoutNow, setLayoutNow] = useState<LayoutKind>(panel.u ? 'site' : 'right');
  useEffect(() => setLayoutNow(panel.u ? 'site' : 'right'), [panel]);
  const panelSide = (url: string | null) => {
    if (url) {
      openLeft(url);
      setLayoutNow('site');
    } else {
      toast('이 창을 오른쪽에 붙였어요. 왼쪽에는 PPT 등을 놓으세요.');
      setLayoutNow('right');
    }
    placePanel();
  };
  /** 큰 화면으로: 원래 탭(없으면 새 탭)에서 강사 화면을 크게 보고 이 작은 창은 닫음 */
  const leaving = useRef(false);
  const goFull = () => {
    if (!openMainWindow('admin', `/admin/r/${roomId}`, roomId)) {
      toast(SPLIT_MESSAGE.blocked, 'error');
      return;
    }
    leaving.current = true;
    window.close();
  };
  useEffect(() => {
    if (!panelMode) markMainWindow('admin', roomId);
  }, [panelMode, roomId]);
  /** 앱 설치: 작은 창(팝업)에서는 설치 창이 뜨지 않아 원래 탭에 설치 안내를 띄우고 그 탭을 앞으로 */
  const installInMain = () => {
    askInstallInMain();
    if (openMainWindow('admin', `/admin/r/${roomId}`, roomId)) toast('큰 화면에 설치 단추를 띄웠어요.');
    else toast(SPLIT_MESSAGE.blocked, 'error');
  };

  // 실수로 탭을 닫으려 하면 한 번 물어봄 ('큰 화면으로'로 닫을 때는 묻지 않음)
  const handed = hand.handed;
  const guard = useCallback(() => !leaving.current && !handed(), [handed]);
  useLeaveGuard(guard);
  /** 실습 창은 하나만: 이미 있으면 그 창을 다시 맞추고, 옮길 수 없는 사이트면 안내만 (force: [새로 열기]) */
  const openLeft = (url: string, force = false) => {
    const left = openPractice(url, splitRects(ratio).practice, force);
    setBlocked(left === 'blocked');
    setKept(left === 'kept' ? Date.now() : 0);
    if (left === 'blocked') toast(SPLIT_MESSAGE.blocked, 'error');
    else if (left === 'arranged') toast('열려 있던 실습 창을 왼쪽 자리에 다시 맞췄어요.', 'success');
  };

  const actions = useMemo<ItemActions>(
    () => ({
      onPin: (item) => void patchItem(item, { pinned: !item.pinned }),
      onHide: (item) => {
        void patchItem(item, { hidden: true });
        toast('연수생 화면에서 거두고 보낼 준비로 옮겼어요.');
      },
      onDelete: (item) => void deleteItem(item),
      onPush: (item) => void pushItem(item),
      onMove: (item, dir) => void patchItem(item, { move: dir }),
      onMoveBefore: (item, beforeId) => void patchItem(item, { before: beforeId }),
      onEdit: (item, patch: ItemEdit) => patchItem(item, patch),
    }),
    [patchItem, deleteItem, pushItem, toast],
  );

  const small = !!pip.win || panelMode || deskMode;
  const body = (
    <ViewProvider value={view}>
    <div
      className={cls(
        'app admin-room',
        showInbox && 'has-drawer',
        pip.win && 'in-pip',
        pip.folded && 'is-folded',
        (panelMode || deskMode) && 'in-panel',
        deskMode && 'in-desk',
      )}
    >
      {pip.folded && (
        <PipMini
          title={room?.name ?? '연수방'}
          count={newSubs.length}
          countLabel="새 제출"
          latest={lastSub ? `${lastSub.nickname}님 · ${SUB_KIND[lastSub.kind]}` : undefined}
          onUnfold={pip.unfold}
        />
      )}
      <header className="topbar">
        <div className="topbar-inner">
          {!pip.win && (
            <button type="button" className="icon-btn" aria-label="연수방 목록" title="연수방 목록" onClick={() => navigate('/admin')}>
              <ArrowLeft size={20} />
            </button>
          )}
          <div className="topbar-title">
            <strong>{room?.name ?? '연수방'}</strong>
            <span>{small ? '강사' : '강사 화면'}</span>
          </div>
          {room?.archivedAt ? (
            <span className="code-chip is-archived" title="보관한 연수방 — 입장코드가 풀려 있어요">
              <Archive size={15} />
              <span>보관됨</span>
            </span>
          ) : room && (
            <button type="button" className="code-chip" onClick={() => setShowJoin(true)} title="입장 안내를 크게 띄우기">
              <span>입장코드</span>
              <b>{room.code}</b>
              <Expand size={14} />
            </button>
          )}
          <MembersButton conn={feed.conn} online={feed.online} members={feed.members} />
          <button
            type="button"
            className={cls('icon-btn', (editingNotice || feed.notice) && 'is-on')}
            aria-label="안내판"
            aria-pressed={editingNotice}
            title={feed.notice ? '안내판 고치기 — 연수생 화면 위쪽에 고정된 안내' : '안내판 — 연수생 화면 위쪽에 고정되는 안내를 써요'}
            onClick={() => setEditingNotice(!editingNotice)}
          >
            <Megaphone size={18} />
          </button>
          <InboxButton unread={unreadSubs} open={showInbox} onToggle={() => setShowInbox(!showInbox)} />
          {pip.win ? (
            <>
              <FoldButton onFold={fold} />
              <PipMenu textScale={pip.textScale} onTextScale={pip.setTextScale} onReturn={pip.close} />
            </>
          ) : (
            <>
              {!panelMode && !deskMode && (
                <button
                  type="button"
                  className={cls('icon-btn', showCompact && 'is-on')}
                  aria-label="화면 배치"
                  aria-pressed={showCompact}
                  title="화면 배치 — 화면이 하나일 때 강사 화면을 오른쪽 작은 창으로"
                  onClick={() => setShowCompact(!showCompact)}
                >
                  <PanelRight size={19} />
                </button>
              )}
              {!panelMode && !deskMode && <DesktopAppButton />}
              {!panelMode && !deskMode && (
                <button
                  type="button"
                  className="icon-btn topbar-export"
                  aria-label="연수방 내용 내려받기"
                  title="연수방 내용 내려받기 — 자료·글·링크(+제출물)를 ZIP 하나로"
                  disabled={!room}
                  onClick={() => setShowExport(true)}
                >
                  <FolderDown size={19} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="연수방 설정"
                title="연수방 설정"
                disabled={!room}
                onClick={() => setShowSettings(true)}
              >
                <Settings size={19} />
              </button>
            </>
          )}
        </div>
        {(pinned.length > 0 || room?.archivedAt || feed.notice || editingNotice || showCompact || panelMode) && (
          <div className="topbar-sub">
            {showCompact && !small && (
              <CompactBar
                practiceUrl={room?.practiceUrl}
                links={links}
                pipSupported={pip.supported}
                ratio={ratio}
                onRatio={changeRatio}
                onPip={() => void openPip()}
                onSide={openSide}
                onClose={() => setShowCompact(false)}
              />
            )}
            {panelMode && !pip.win && (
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
                label="강사 작은 창"
                picker={(close) => (
                  <LayoutPicker
                    who="admin"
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
            )}
            {room?.archivedAt && (
              <div className="notice archived-notice admin-archived" role="status">
                <Archive size={15} />
                <span>보관한 연수방이에요. 새로 들어올 수 없고, 들어와 있던 연수생은 자료 보기·받기만 해요.</span>
                <button type="button" className="btn btn-sm" onClick={() => void restore()}>
                  <ArchiveRestore size={14} />
                  다시 열기
                </button>
              </div>
            )}
            <NoticeEditor
              roomId={roomId}
              notice={feed.notice}
              editing={editingNotice}
              onEditing={setEditingNotice}
              onSaved={feed.setNotice}
              onAuthLost={onAuthLost}
            />
            {pinned.length > 0 && <PinnedBar items={pinned} />}
          </div>
        )}
      </header>

      <main className="feed">
        <Timeline
          items={sent}
          roomId={roomId}
          loaded={feed.loaded}
          follow="always"
          actions={actions}
          empty={
            <>
              <strong>아직 보낸 자료가 없어요</strong>
              <span>아래 입력창에 텍스트·링크를 쓰거나, 파일을 끌어다 놓으면 연수생 화면에 바로 나타나요.</span>
            </>
          }
        />
      </main>

      <div className="dock" ref={dock}>
        <div className="dock-inner">
          {queued.length > 0 && (
            <QueuePanel
              items={queued}
              onSend={(item) => void patchItem(item, { hidden: false })}
              onDelete={(item) => void deleteItem(item)}
            />
          )}
          <UploadList entries={uploads.entries} onCancel={uploads.cancel} onRetry={uploads.retry} />
          <Composer
            queueMode={queueMode}
            onQueueMode={setQueueMode}
            onSendText={sendText}
            onSendDivider={sendDivider}
            onFiles={(files) => addFiles(files, queueMode)}
          />
        </div>
      </div>

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-box">
            <Upload size={34} />
            <b>여기에 놓으면 {queueMode ? '보낼 준비에 넣어요' : '바로 보내요'}</b>
            <span>여러 파일을 한꺼번에 놓아도 돼요</span>
          </div>
        </div>
      )}

      {showInbox && (
        <InboxDrawer
          roomName={room?.name ?? '연수방'}
          roomId={roomId}
          subs={feed.subs}
          loaded={feed.subsLoaded}
          members={feed.members}
          liveItemIds={liveItemIds}
          onClose={closeInbox}
          onRead={(ids) => void markRead(ids)}
          onShare={shareSub}
          onDelete={(sub) => void deleteSub(sub)}
        />
      )}

      <InstallAsk active={!panelMode && !deskMode} />
      {showExport && room && (
        <Suspense fallback={null}>
          <ExportDialog
            roomId={roomId}
            roomName={room.name}
            items={sent}
            notice={feed.notice}
            subs={feed.subs}
            onClose={() => setShowExport(false)}
          />
        </Suspense>
      )}

      {showJoin && room && !room.archivedAt && <JoinInfo room={room} onClose={() => setShowJoin(false)} />}
      {showSettings && room && (
        <RoomSettings
          room={room}
          onClose={() => setShowSettings(false)}
          onSaved={setRoom}
          onDeleted={() => navigate('/admin')}
          onExport={() => setShowExport(true)}
        />
      )}
    </div>
    </ViewProvider>
  );

  return (
    <>
      <div ref={attachHome} className="room-home" />
      {pip.win && (
        <PipAway roomName={room?.name ?? '연수방'} onReturn={pip.close} />
      )}
      {createPortal(body, host)}
      <HandOffCover state={hand.state} reason={hand.reason} who="admin" onBack={hand.takeBack} />
    </>
  );
}

/** 화면 배치: 화면이 하나일 때 강사 화면을 오른쪽 작은 창으로 (그림으로 고르기) */
function CompactBar({
  practiceUrl,
  links,
  pipSupported,
  ratio,
  onRatio,
  onPip,
  onSide,
  onClose,
}: {
  practiceUrl?: string;
  links: SplitLink[];
  pipSupported: boolean;
  ratio: number;
  onRatio: (ratio: number) => void;
  onPip: () => void;
  onSide: (url: string | null) => void;
  onClose: () => void;
}) {
  return (
    <div className="split-bar compact-bar is-open">
      <div className="split-row">
        <span className="split-icon" aria-hidden="true">
          <PanelRight size={16} />
        </span>
        <span className="split-text">
          <b>화면 배치</b>
          <span className="split-sub">화면이 하나일 때 강사 화면을 작게</span>
        </span>
        <div className="split-actions">
          <button type="button" className="nb-icon" aria-label="화면 배치 닫기" title="닫기" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </div>
      <div className="split-menu is-picker">
        <LayoutPicker
          who="admin"
          practiceUrl={practiceUrl}
          links={links}
          ratio={ratio}
          onRatio={onRatio}
          pipSupported={pipSupported}
          onFloat={onPip}
          onSide={onSide}
        />
        <p className="compact-note">
          연수생 화면은 그대로예요. 자료 보내기·안내판·제출함은 작은 창에서도 모두 쓸 수 있어요.
        </p>
      </div>
    </div>
  );
}

/** 강사 화면을 위에 띄워 둔 동안 원래 탭 */
function PipAway({ roomName, onReturn }: { roomName: string; onReturn: () => void }) {
  return (
    <div className="pip-away">
      <div className="pip-away-card">
        <span className="pip-away-icon" aria-hidden="true">
          <PictureInPicture2 size={30} />
        </span>
        <h1>강사 화면을 위에 띄워 두었어요</h1>
        <p>
          <b>{roomName}</b>의 자료 보내기·안내판·제출함은 작은 창에서 계속 써요. PPT나 실습 사이트를 눌러도 그 창은 위에 떠
          있어요.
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
