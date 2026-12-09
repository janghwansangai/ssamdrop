// 링크 미리 보기: 유튜브 영상, 구글 드라이브·문서·프레젠테이션·스프레드시트

export interface YouTubeRef {
  id: string;
  start?: number;
}

function parseUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

function parseStart(t: string | null): number | undefined {
  if (!t) return undefined;
  if (/^\d+s?$/.test(t)) return Number.parseInt(t, 10) || undefined;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m) return undefined;
  const sec = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return sec > 0 ? sec : undefined;
}

export function youTubeOf(url: string): YouTubeRef | null {
  const u = parseUrl(url);
  if (!u) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else id = /^\/(?:embed|shorts|live|v)\/([^/]+)/.exec(u.pathname)?.[1] ?? null;
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return { id, start: parseStart(u.searchParams.get('t') ?? u.searchParams.get('start')) };
}

export function youTubeThumb(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

export function youTubeEmbed({ id, start }: YouTubeRef): string {
  const q = new URLSearchParams({ autoplay: '1', rel: '0', playsinline: '1' });
  if (start) q.set('start', String(start));
  return `https://www.youtube-nocookie.com/embed/${id}?${q.toString()}`;
}

export interface GooglePreview {
  src: string;
  /** 드라이브 파일 / 문서 / 프레젠테이션 / 스프레드시트 */
  label: string;
  /** 가로:세로 */
  ratio: string;
}

const DOC_KINDS: Record<string, { label: string; ratio: string; path: string }> = {
  document: { label: '문서', ratio: '4 / 5', path: 'preview' },
  presentation: { label: '프레젠테이션', ratio: '16 / 10', path: 'embed' },
  spreadsheets: { label: '스프레드시트', ratio: '4 / 3', path: 'preview' },
};

export function googlePreviewOf(url: string): GooglePreview | null {
  const u = parseUrl(url);
  if (!u || u.protocol !== 'https:') return null;
  if (u.hostname === 'drive.google.com') {
    const id = /^\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname)?.[1] ?? (u.pathname === '/open' ? u.searchParams.get('id') : null);
    if (!id || !/^[A-Za-z0-9_-]{10,}$/.test(id)) return null;
    return { src: `https://drive.google.com/file/d/${id}/preview`, label: '드라이브 파일', ratio: '4 / 3' };
  }
  if (u.hostname === 'docs.google.com') {
    const m = /^\/(document|presentation|spreadsheets)\/d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname);
    if (!m) return null;
    const kind = DOC_KINDS[m[1]!]!;
    return { src: `https://docs.google.com/${m[1]}/d/${m[2]}/${kind.path}`, label: kind.label, ratio: kind.ratio };
  }
  return null;
}
