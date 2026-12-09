import { Check, FileText, Film, ImageIcon, Link2, MessageSquareText, Share2 } from 'lucide-react';
import type { Submission, SubmissionKind } from '../../shared/types';
import { cls } from '../lib/format';

/** 연수생이 보낸 것의 종류 아이콘 */
export function SubKindIcon({ kind, size = 16 }: { kind: SubmissionKind; size?: number }) {
  switch (kind) {
    case 'text':
      return <MessageSquareText size={size} />;
    case 'link':
      return <Link2 size={size} />;
    case 'image':
      return <ImageIcon size={size} />;
    case 'video':
      return <Film size={size} />;
    default:
      return <FileText size={size} />;
  }
}

/** 목록에 보여줄 짧은 이름 */
export function subLabel(sub: Submission): string {
  switch (sub.kind) {
    case 'text':
      return (sub.text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '텍스트';
    case 'link':
      return sub.url ?? '링크';
    default:
      return sub.file?.name ?? '파일';
  }
}

/** 보냄 / 강사님 확인 / 모두에게 공유됨 */
export function SubStatus({ sub }: { sub: Submission }) {
  if (sub.sharedItemId) {
    return (
      <span className="sub-status is-shared">
        <Share2 size={12} />
        모두에게 공유됨
      </span>
    );
  }
  return (
    <span className={cls('sub-status', sub.read && 'is-read')}>
      {sub.read && <Check size={12} />}
      {sub.read ? '강사님 확인' : '보냄'}
    </span>
  );
}
