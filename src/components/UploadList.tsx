import { RefreshCw, X } from 'lucide-react';
import { cls, formatBytes, formatEta } from '../lib/format';
import type { UploadEntry } from '../lib/useUploads';

/** 올리는 중인 파일 목록 (진행률·속도·남은 시간, 실패하면 다시·취소) */
export function UploadList({
  entries,
  onCancel,
  onRetry,
}: {
  entries: UploadEntry[];
  onCancel: (id: number) => void;
  onRetry: (id: number) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="uploads">
      {entries.map((e) => {
        const pct = e.size > 0 ? Math.min(100, Math.floor((e.loaded / e.size) * 100)) : 100;
        let meta: string;
        if (e.status === 'waiting') meta = '차례를 기다리는 중';
        else if (e.status === 'saving') meta = '보내는 중…';
        else if (e.status === 'error') meta = e.error ?? '올리지 못했어요';
        else {
          const eta = e.speed > 0 ? formatEta((e.size - e.loaded) / e.speed) : '';
          meta = `${pct}% · ${formatBytes(e.loaded)} / ${formatBytes(e.size)}${e.speed > 0 ? ` · ${formatBytes(e.speed)}/s` : ''}${eta ? ` · ${eta} 남음` : ''}`;
        }
        return (
          <div key={e.id} className={cls('upload', `is-${e.status}`)}>
            <div className="upload-top">
              <span className="upload-name">{e.name}</span>
              {e.status === 'error' && e.retryable !== false && (
                <button type="button" className="btn btn-sm" onClick={() => onRetry(e.id)}>
                  <RefreshCw size={14} />
                  다시
                </button>
              )}
              <button
                type="button"
                className="icon-btn sm"
                aria-label={e.status === 'error' ? '닫기' : '취소'}
                title={e.status === 'error' ? '닫기' : '취소'}
                onClick={() => onCancel(e.id)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="upload-meta">{meta}</div>
            <div className="progress" aria-hidden="true">
              <span style={{ width: `${e.status === 'error' ? 100 : pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
