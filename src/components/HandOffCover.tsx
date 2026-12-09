import { Maximize2, PanelRight } from 'lucide-react';
import type { HandOffState, StayReason } from '../trainee/useHandOff';

/**
 * 큰 화면을 작은 창으로 넘겼을 때 큰 화면에 덮는 안내 (useHandOff).
 * 곧 닫히는 중이거나, 브라우저가 닫기를 막았거나, 쓰던 글이 있어 닫지 않았을 때.
 */
export function HandOffCover({
  state,
  reason,
  who,
  onBack,
}: {
  state: HandOffState;
  reason: StayReason;
  who: 'admin' | 'trainee';
  onBack: () => void;
}) {
  if (state === 'off') return null;
  const small = who === 'admin' ? '강사 작은 창' : '자료창';
  return (
    <div className="handoff-cover" role="dialog" aria-modal="true" aria-labelledby="handoff-title">
      <div className="handoff-card">
        <PanelRight size={40} strokeWidth={1.6} aria-hidden="true" />
        {state === 'moving' ? (
          <>
            <strong id="handoff-title">오른쪽 {small}으로 옮기는 중이에요</strong>
            <p>이 창은 곧 저절로 닫혀요.</p>
          </>
        ) : (
          <>
            <strong id="handoff-title">지금은 오른쪽 {small}에서 쓰고 있어요</strong>
            <p>
              {reason === 'typing'
                ? '이 창에 아직 보내지 않은 글이 있어서 닫지 않았어요. [여기서 크게 쓰기]로 돌아와 글을 마무리해 주세요.'
                : '이 창은 닫아도 돼요.'}
            </p>
            <p className="handoff-hint">
              큰 화면이 필요하면 {small}에서 <b>화면 배치 ▾ → 큰 화면으로</b>를 누르세요.
            </p>
          </>
        )}
        <button type="button" className="btn" onClick={onBack}>
          <Maximize2 size={16} aria-hidden="true" />
          여기서 크게 쓰기
        </button>
      </div>
    </div>
  );
}
