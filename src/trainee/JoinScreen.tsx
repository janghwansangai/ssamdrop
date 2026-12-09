import { ArrowRight, LoaderCircle } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { MAX_NICKNAME } from '../../shared/limits';
import type { TraineeMe } from '../../shared/types';
import { Logo } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { getClientId, loadNickname, saveNickname } from '../lib/storage';

function codeFromUrl(): string {
  const raw = new URLSearchParams(window.location.search).get('code') ?? '';
  return raw.replace(/\D/g, '').slice(0, 4);
}

export function JoinScreen({ notice, onJoined }: { notice: string | null; onJoined: (me: TraineeMe) => void }) {
  const [code, setCode] = useState(codeFromUrl);
  const [nickname, setNickname] = useState(loadNickname);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prefilled = code.length === 4;

  // 입장 링크(…/?code=1234)로 들어왔으면 주소창에서 코드를 지움
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const valid = code.length === 4 && nickname.trim().length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const me = await api<TraineeMe>('/api/join', {
        method: 'POST',
        body: { code, nickname: nickname.trim(), clientId: getClientId() },
      });
      saveNickname(nickname.trim());
      onJoined(me);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="join-page">
      <form className="join-card" onSubmit={submit}>
        <Logo size={40} />
        <h1>연수 자료 받기</h1>
        <p className="join-sub">강사님이 알려 준 입장코드와 닉네임을 입력하세요.</p>

        {notice && !error && <p className="notice">{notice}</p>}

        <label className="field">
          <span className="field-label">입장코드</span>
          <input
            className="code-input"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]*"
            maxLength={4}
            placeholder="0000"
            value={code}
            autoFocus={!prefilled}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
            aria-describedby={error ? 'join-error' : undefined}
          />
        </label>

        <label className="field">
          <span className="field-label">닉네임</span>
          <input
            className="input"
            maxLength={MAX_NICKNAME}
            placeholder="예) 김선생, 3학년 2반"
            value={nickname}
            autoFocus={prefilled}
            autoComplete="nickname"
            onChange={(e) => setNickname(e.target.value)}
          />
        </label>

        {error && (
          <p id="join-error" className="form-error" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={!valid || busy}>
          {busy ? <LoaderCircle size={18} className="spin" /> : null}
          입장하기
          {!busy && <ArrowRight size={18} />}
        </button>
        <p className="join-foot">가입이나 로그인은 필요 없어요.</p>
      </form>
    </div>
  );
}
