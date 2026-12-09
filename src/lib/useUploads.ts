import { useCallback, useEffect, useRef, useState } from 'react';
import { IMAGE_TYPES, VIDEO_TYPES } from '../../shared/limits';
import { errorMessage, isUnauthorized } from './api';
import { prepareImage } from './image';
import { UploadCancelled, uploadFile, type UploadTask } from './upload';
import { useViewWindow, type ViewWindow } from './view';

// 고른 파일들을 올리고, 다 올라가면 자료(강사) 또는 제출(연수생)로 만듦.
// 파일 3개까지 동시에 올리지만, 만들어지는 순서는 고른 순서대로.

export interface UploadEntry {
  id: number;
  name: string;
  size: number;
  loaded: number;
  /** 초당 바이트 */
  speed: number;
  status: 'waiting' | 'uploading' | 'saving' | 'error';
  error?: string;
  /** false면 '다시' 버튼을 보이지 않음 (예: 파일이 너무 큼) */
  retryable?: boolean;
}

/** 다 올라간 파일로 만들 자료(또는 제출)의 내용 */
export interface UploadedInput {
  kind: 'image' | 'video' | 'file';
  fileId: string;
  previewId?: string;
  width?: number;
  height?: number;
}

interface Options {
  /** 올리는 주소: 강사 /api/rooms/방ID, 연수생 /api/rooms/방ID/sub */
  apiBase: string;
  /** 다 올라가면 자료·제출을 만듦 (flag: 강사의 '보낼 준비' 여부) */
  create: (input: UploadedInput, flag: boolean) => Promise<void>;
  onAuthLost: () => void;
  /** 파일 하나 최대 크기 (넘으면 올리지 않고 안내) */
  maxFileSize?: number;
  tooLargeMessage?: string;
}

const MAX_PARALLEL_FILES = 3;

function kindOf(type: string): UploadedInput['kind'] {
  if (IMAGE_TYPES.includes(type)) return 'image';
  if (VIDEO_TYPES.includes(type)) return 'video';
  return 'file';
}

function previewName(name: string, type: string): string {
  const base = name.replace(/\.[^.]+$/, '');
  return `${base}-미리보기.${type === 'image/webp' ? 'webp' : 'jpg'}`;
}

export function useUploads({ apiBase, create, onAuthLost, maxFileSize, tooLargeMessage }: Options) {
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const controls = useRef(new Map<number, { cancel: () => void; retry: () => void }>());
  const nextId = useRef(1);
  const running = useRef(0);
  const waiting = useRef<(() => void)[]>([]);
  const order = useRef<Promise<void>>(Promise.resolve());
  // 화면이 다시 그려져도 최신 함수를 쓰도록
  const createRef = useRef(create);
  createRef.current = create;
  const authLostRef = useRef(onAuthLost);
  authLostRef.current = onAuthLost;

  const patch = useCallback((id: number, p: Partial<UploadEntry>) => {
    setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...p } : e)));
  }, []);

  const drop = useCallback((id: number) => {
    controls.current.delete(id);
    setEntries((list) => list.filter((e) => e.id !== id));
  }, []);

  const acquire = useCallback(
    () =>
      new Promise<() => void>((resolve) => {
        const grant = () => {
          running.current++;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            running.current--;
            waiting.current.shift()?.();
          });
        };
        if (running.current < MAX_PARALLEL_FILES) grant();
        else waiting.current.push(grant);
      }),
    [],
  );

  const startOne = useCallback(
    (file: File, flag: boolean) => {
      const id = nextId.current++;
      if (maxFileSize !== undefined && file.size > maxFileSize) {
        setEntries((list) => [
          ...list,
          {
            id,
            name: file.name,
            size: file.size,
            loaded: 0,
            speed: 0,
            status: 'error',
            error: tooLargeMessage ?? '파일이 너무 커요.',
            retryable: false,
          },
        ]);
        controls.current.set(id, { cancel: () => drop(id), retry: () => undefined });
        return;
      }

      let cancelled = false;
      let tasks: UploadTask[] = [];
      setEntries((list) => [
        ...list,
        { id, name: file.name, size: file.size, loaded: 0, speed: 0, status: 'waiting' },
      ]);
      controls.current.set(id, {
        cancel: () => {
          cancelled = true;
          for (const t of tasks) t.cancel();
          drop(id);
        },
        retry: () => {
          drop(id);
          startOne(file, flag);
        },
      });

      const uploaded = (async (): Promise<UploadedInput | null> => {
        const release = await acquire();
        try {
          if (cancelled) return null;
          patch(id, { status: 'uploading' });
          const kind = kindOf(file.type);
          const prepared = kind === 'image' ? await prepareImage(file) : null;
          let mark = { t: performance.now(), loaded: 0 };
          let speed = 0;
          const main = uploadFile(apiBase, file, file.name, ({ loaded }) => {
            const now = performance.now();
            const dt = (now - mark.t) / 1000;
            if (dt >= 0.5) {
              const instant = (loaded - mark.loaded) / dt;
              speed = speed ? speed * 0.6 + instant * 0.4 : instant;
              mark = { t: now, loaded };
            }
            patch(id, { loaded, speed });
          });
          const preview = prepared?.preview
            ? uploadFile(apiBase, prepared.preview, previewName(file.name, prepared.preview.type), () => undefined)
            : null;
          tasks = preview ? [main, preview] : [main];
          const [ref, previewRef] = await Promise.all([
            main.promise,
            // 미리보기는 실패해도 원본만으로 보여줄 수 있음
            preview ? preview.promise.catch(() => null) : Promise.resolve(null),
          ]);
          return { kind, fileId: ref.id, previewId: previewRef?.id, width: prepared?.width, height: prepared?.height };
        } finally {
          release();
        }
      })();

      // 앞에 고른 파일이 먼저 만들어진 뒤에 이 파일을 만듦
      order.current = order.current.then(async () => {
        try {
          const input = await uploaded;
          if (!input || cancelled) return;
          patch(id, { status: 'saving', loaded: file.size });
          await createRef.current(input, flag);
          drop(id);
        } catch (e) {
          if (cancelled || e instanceof UploadCancelled) {
            drop(id);
            return;
          }
          if (isUnauthorized(e)) authLostRef.current();
          patch(id, { status: 'error', error: errorMessage(e) });
        }
      });
    },
    [apiBase, maxFileSize, tooLargeMessage, acquire, patch, drop],
  );

  const add = useCallback(
    (files: File[], flag = false) => {
      for (const file of files) startOne(file, flag);
    },
    [startOne],
  );

  const cancel = useCallback((id: number) => controls.current.get(id)?.cancel(), []);
  const retry = useCallback((id: number) => controls.current.get(id)?.retry(), []);

  // 올리는 중에 창을 닫으려 하면 한 번 더 물어봄
  const busy = entries.some((e) => e.status !== 'error');
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  // 화면을 떠나면 올리던 것 취소
  useEffect(() => {
    const map = controls.current;
    return () => {
      for (const c of [...map.values()]) c.cancel();
    };
  }, []);

  return { entries, add, cancel, retry };
}

/** 클립보드에서 붙여넣은 이미지(image.png)에 알아보기 쉬운 이름을 붙임 */
export function renamePasted(files: File[]): File[] {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  return files.map((f, i) => {
    if (f.name && f.name !== 'image.png') return f;
    const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
    const suffix = files.length > 1 ? `-${i + 1}` : '';
    return new File([f], `붙여넣은 이미지 ${stamp}${suffix}.${ext}`, { type: f.type });
  });
}

/** 파일을 화면 아무 곳에나 끌어다 놓으면 받기 (끄는 동안 dragging = true) */
export function useWindowFileDrop(
  onFiles: (files: File[]) => void,
  enabled = true,
  /** 받을 창 (없으면 지금 그려진 창) */
  target?: ViewWindow,
): boolean {
  const viewWin = useViewWindow();
  const win = target ?? viewWin;
  const [dragging, setDragging] = useState(false);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  useEffect(() => {
    if (!enabled) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length > 0) onFilesRef.current(files);
    };
    win.addEventListener('dragenter', onEnter);
    win.addEventListener('dragover', onOver);
    win.addEventListener('dragleave', onLeave);
    win.addEventListener('drop', onDrop);
    return () => {
      win.removeEventListener('dragenter', onEnter);
      win.removeEventListener('dragover', onOver);
      win.removeEventListener('dragleave', onLeave);
      win.removeEventListener('drop', onDrop);
    };
  }, [enabled, win]);

  return dragging;
}
