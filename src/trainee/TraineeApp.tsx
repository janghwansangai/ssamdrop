import { useCallback, useEffect, useState } from 'react';
import type { TraineeMe } from '../../shared/types';
import { Splash } from '../components/ui';
import { api, ApiError } from '../lib/api';
import type { EndReason } from '../lib/realtime';
import { JoinScreen } from './JoinScreen';
import { RoomScreen } from './RoomScreen';

export default function TraineeApp() {
  const [checked, setChecked] = useState(false);
  const [me, setMe] = useState<TraineeMe | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 전에 입장한 적이 있으면 바로 연수방으로
  useEffect(() => {
    api<TraineeMe>('/api/me')
      .then(setMe)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'room_closed') {
          setNotice('전에 들어갔던 연수방이 닫혔어요. 새 입장코드를 입력해 주세요.');
        }
      })
      .finally(() => setChecked(true));
  }, []);

  const leave = useCallback(() => {
    void api('/api/leave', { method: 'POST' }).catch(() => undefined);
    setNotice(null);
    setMe(null);
  }, []);

  const ended = useCallback((reason: EndReason) => {
    setNotice(
      reason === 'room_closed'
        ? '연수방이 닫혔어요. 새 입장코드를 받았다면 다시 입장해 주세요.'
        : '입장 정보가 만료됐어요. 다시 입장해 주세요.',
    );
    setMe(null);
  }, []);

  if (!checked) return <Splash />;
  if (!me) return <JoinScreen notice={notice} onJoined={setMe} />;
  return <RoomScreen me={me} onLeave={leave} onEnded={ended} />;
}
