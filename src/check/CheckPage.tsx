import { ArrowLeft, Download, Gauge, LoaderCircle, MapPin, RotateCcw, Timer, Upload } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { CheckInfo } from '../../shared/types';
import { Logo } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { cls } from '../lib/format';

// 연결 점검 (/check): 연수 전에 연수 장소의 컴퓨터에서 열어
// ① 어느 Cloudflare 데이터센터로 연결되는지 ② 응답 속도 ③ 내려받기 ④ 올리기 속도를 잼.

type Level = 'good' | 'ok' | 'warn' | 'info';

interface Result {
  value: string;
  level: Level;
  note: string;
}

type Key = 'place' | 'rtt' | 'down' | 'up';

const COLO_CITY: Record<string, string> = {
  ICN: '서울(인천)',
  SEL: '서울',
  PUS: '부산',
  NRT: '도쿄',
  HND: '도쿄',
  KIX: '오사카',
  FUK: '후쿠오카',
  OKA: '오키나와',
  TPE: '타이베이',
  KHH: '가오슝',
  HKG: '홍콩',
  MFM: '마카오',
  SIN: '싱가포르',
  KUL: '쿠알라룸푸르',
  BKK: '방콕',
  MNL: '마닐라',
  SGN: '호찌민',
  HAN: '하노이',
  LAX: '로스앤젤레스',
  SJC: '산호세',
  SFO: '샌프란시스코',
  SEA: '시애틀',
  ORD: '시카고',
  DFW: '댈러스',
  IAD: '워싱턴',
  EWR: '뉴욕',
  FRA: '프랑크푸르트',
  AMS: '암스테르담',
  LHR: '런던',
  CDG: '파리',
  SYD: '시드니',
};
const KOREA = new Set(['ICN', 'SEL', 'PUS']);
const NEARBY = new Set(['NRT', 'HND', 'KIX', 'FUK', 'OKA', 'TPE', 'KHH', 'HKG', 'MFM']);

const LEVEL_LABEL: Record<Level, string> = { good: '좋아요', ok: '괜찮아요', warn: '느려요', info: '참고' };

function isLocalHost(): boolean {
  const h = location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h)
  );
}

function median(list: number[]): number {
  const s = [...list].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function mbps(bytes: number, ms: number): number {
  return (bytes * 8) / (Math.max(ms, 1) / 1000) / 1_000_000;
}

function formatMbps(v: number): string {
  return v >= 100 ? `${Math.round(v)} Mbps` : `${v.toFixed(1)} Mbps`;
}

function formatDuration(sec: number): string {
  if (sec < 1) return '1초 이내';
  if (sec < 60) return `약 ${Math.ceil(sec)}초`;
  const m = Math.round(sec / 60);
  return m < 60 ? `약 ${m}분` : `약 ${Math.floor(m / 60)}시간 ${m % 60}분`;
}

async function ping(): Promise<number> {
  const t0 = performance.now();
  const res = await fetch(`/api/check?t=${Date.now()}`, { cache: 'no-store' });
  await res.arrayBuffer();
  return performance.now() - t0;
}

async function measureDown(mb: number, onProgress: (ratio: number) => void): Promise<{ bytes: number; ms: number }> {
  const res = await fetch(`/api/check/down?mb=${mb}&t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? '내려받기 점검에 실패했어요.');
  }
  const total = mb * 1024 * 1024;
  const reader = res.body.getReader();
  const t0 = performance.now();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    onProgress(Math.min(1, bytes / total));
  }
  return { bytes, ms: performance.now() - t0 };
}

function randomBlob(bytes: number): Blob {
  const buf = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i += 65_536) crypto.getRandomValues(buf.subarray(i, Math.min(bytes, i + 65_536)));
  return new Blob([buf], { type: 'application/octet-stream' });
}

async function measureUp(mb: number): Promise<{ bytes: number; ms: number }> {
  const body = randomBlob(mb * 1024 * 1024);
  const t0 = performance.now();
  const res = await fetch('/api/check/up', { method: 'POST', body, cache: 'no-store' });
  const data = (await res.json().catch(() => null)) as { bytes?: number; message?: string } | null;
  if (!res.ok) throw new Error(data?.message ?? '올리기 점검에 실패했어요.');
  return { bytes: data?.bytes ?? body.size, ms: performance.now() - t0 };
}

export default function CheckPage() {
  const [results, setResults] = useState<Partial<Record<Key, Result>>>({});
  const [current, setCurrent] = useState<Key | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const local = useRef(isLocalHost()).current;
  const runId = useRef(0);

  useEffect(() => {
    document.title = '연결 점검 · 쌤드롭';
  }, []);

  const set = (key: Key, r: Result) => setResults((prev) => ({ ...prev, [key]: r }));

  const run = useCallback(async () => {
    const id = ++runId.current;
    const alive = () => id === runId.current;
    setResults({});
    setError(null);
    setDone(false);
    try {
      // ① 연결 위치
      setCurrent('place');
      const info = await api<CheckInfo>('/api/check');
      if (!alive()) return;
      const city = COLO_CITY[info.colo];
      if (info.colo === '?' || local) {
        set('place', {
          value: info.colo === '?' ? '알 수 없음' : `${city ?? info.colo}`,
          level: 'info',
          note: '개발용 컴퓨터에서 열려 있어요. 배포한 주소에서 점검하면 실제 위치가 나와요.',
        });
      } else if (KOREA.has(info.colo)) {
        set('place', { value: city ?? info.colo, level: 'good', note: '한국 안의 가까운 데이터센터로 연결돼요.' });
      } else if (NEARBY.has(info.colo)) {
        set('place', {
          value: city ?? info.colo,
          level: 'ok',
          note: '가까운 해외 데이터센터로 연결돼요. 쓰는 데 문제없어요.',
        });
      } else {
        set('place', {
          value: city ?? info.colo,
          level: 'warn',
          note: '먼 곳을 돌아서 연결돼요. 큰 파일은 느릴 수 있으니 미리 올려 두세요.',
        });
      }

      // ② 응답 속도 (첫 번째는 연결 준비 시간이 섞이므로 빼고 5번의 가운데 값)
      setCurrent('rtt');
      await ping();
      const times: number[] = [];
      for (let i = 0; i < 5; i++) times.push(await ping());
      if (!alive()) return;
      const rtt = median(times);
      set('rtt', {
        value: `${Math.round(rtt)} ms`,
        level: rtt < 60 ? 'good' : rtt < 150 ? 'ok' : 'warn',
        note:
          rtt < 60
            ? '자료가 거의 바로 나타나요.'
            : rtt < 150
              ? '자료가 나타나는 데 아주 잠깐 걸려요.'
              : '자료가 나타나는 데 조금 걸릴 수 있어요.',
      });

      // ③ 내려받기 (빠르면 더 큰 크기로 한 번 더 재서 정확하게)
      setCurrent('down');
      setProgress(0);
      let down = await measureDown(10, (r) => alive() && setProgress(r * 0.4));
      if (!alive()) return;
      if (down.ms < 1500) {
        down = await measureDown(25, (r) => alive() && setProgress(0.4 + r * 0.6));
        if (!alive()) return;
      }
      setProgress(1);
      const dv = mbps(down.bytes, down.ms);
      set('down', {
        value: formatMbps(dv),
        level: dv >= 50 ? 'good' : dv >= 15 ? 'ok' : 'warn',
        note: `100MB 자료 받기: ${formatDuration((100 * 8) / dv)}`,
      });

      // ④ 올리기 (요청 왕복 시간은 빼고 계산)
      setCurrent('up');
      let up = await measureUp(4);
      if (!alive()) return;
      if (up.ms < 1000) {
        up = await measureUp(16);
        if (!alive()) return;
      }
      const uv = mbps(up.bytes, Math.max(up.ms - rtt, up.ms * 0.5));
      set('up', {
        value: formatMbps(uv),
        level: uv >= 20 ? 'good' : uv >= 5 ? 'ok' : 'warn',
        note: `1GB 영상 올리기: ${formatDuration((1024 * 8) / uv)}`,
      });
      setDone(true);
    } catch (e) {
      if (!alive()) return;
      setError(e instanceof Error && !(e instanceof TypeError) ? e.message : errorMessage(e));
    } finally {
      if (alive()) setCurrent(null);
    }
  }, [local]);

  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  const running = current !== null;
  const levels = Object.values(results).map((r) => r.level);
  const hasWarn = levels.includes('warn');

  return (
    <div className="app check-page">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="icon-btn" href="/admin" aria-label="강사 화면으로" title="강사 화면으로">
            <ArrowLeft size={20} />
          </a>
          <Logo size={26} withName={false} />
          <div className="topbar-title">
            <strong>연결 점검</strong>
            <span>쌤드롭</span>
          </div>
        </div>
      </header>

      <main className="page check">
        <section className="panel check-hero">
          <span className="check-icon" aria-hidden="true">
            <Gauge size={26} />
          </span>
          <div className="check-hero-text">
            <h1>연수 장소 인터넷 점검</h1>
            <p>연수 전에 연수 장소의 컴퓨터에서 이 화면을 열어 보세요. 30초쯤 걸려요.</p>
          </div>
          <button type="button" className="btn btn-primary btn-lg" disabled={running} onClick={() => void run()}>
            {running ? (
              <>
                <LoaderCircle size={18} className="spin" />
                점검하는 중…
              </>
            ) : done || error ? (
              <>
                <RotateCcw size={18} />
                다시 점검
              </>
            ) : (
              '점검 시작'
            )}
          </button>
        </section>

        {local && (
          <p className="notice">
            지금은 개발용 주소({location.host})라 내 컴퓨터 안에서만 오가서 실제보다 훨씬 빠르게 나와요. 배포한 주소에서
            다시 점검하세요.
          </p>
        )}

        <section className="panel check-list" aria-live="polite">
          <CheckRow
            icon={<MapPin size={20} />}
            title="연결되는 곳"
            desc="가까울수록 빨라요"
            result={results.place}
            active={current === 'place'}
          />
          <CheckRow
            icon={<Timer size={20} />}
            title="응답 속도"
            desc="자료가 화면에 나타나기까지"
            result={results.rtt}
            active={current === 'rtt'}
          />
          <CheckRow
            icon={<Download size={20} />}
            title="내려받기"
            desc="연수생이 자료를 받는 속도"
            result={results.down}
            active={current === 'down'}
            progress={current === 'down' ? progress : undefined}
          />
          <CheckRow
            icon={<Upload size={20} />}
            title="올리기"
            desc="강사님이 파일을 올리는 속도"
            result={results.up}
            active={current === 'up'}
          />
        </section>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {done && (
          <section className={cls('panel check-summary', hasWarn ? 'is-warn' : 'is-good')}>
            <b>{hasWarn ? '조금 느린 부분이 있어요' : '이 장소에서 쌤드롭을 편하게 쓸 수 있어요 👍'}</b>
            <ul>
              {hasWarn && <li>큰 파일은 연수 전에 ‘보낼 준비’에 미리 올려 두고, 필요할 때 보내기만 누르세요.</li>}
              <li>연수생이 많으면 같은 인터넷을 나눠 쓰므로, 큰 영상은 유튜브 링크로 나누는 것도 좋아요.</li>
              <li>속도는 시간대에 따라 달라져요. 연수 당일 아침에 한 번 더 점검해 보세요.</li>
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

function CheckRow({
  icon,
  title,
  desc,
  result,
  active,
  progress,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  result?: Result;
  active: boolean;
  progress?: number;
}) {
  return (
    <div className={cls('check-row', active && 'is-active', result && `is-${result.level}`)}>
      <span className="check-row-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="check-row-main">
        <b>{title}</b>
        <span>{result?.note ?? desc}</span>
        {progress !== undefined && (
          <div className="progress" aria-hidden="true">
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
      </div>
      <div className="check-row-value">
        {result ? (
          <>
            <strong>{result.value}</strong>
            <span className={cls('check-level', `is-${result.level}`)}>{LEVEL_LABEL[result.level]}</span>
          </>
        ) : active ? (
          <LoaderCircle size={20} className="spin" aria-label="재는 중" />
        ) : (
          <span className="check-wait">—</span>
        )}
      </div>
    </div>
  );
}
