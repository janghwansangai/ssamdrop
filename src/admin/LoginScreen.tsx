import { LoaderCircle, LockKeyhole } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Logo } from '../components/ui';
import { api, errorMessage } from '../lib/api';

export function LoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/api/admin/login', { method: 'POST', body: { password } });
      onLoggedIn();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="join-page">
      <form className="join-card" onSubmit={submit}>
        <Logo size={40} />
        <h1>강사 로그인</h1>
        <p className="join-sub">관리자 비밀번호를 입력하세요.</p>
        {/* 비밀번호 관리자가 저장할 수 있게 하는 숨은 아이디 칸 */}
        <input type="text" name="username" autoComplete="username" value="쌤드롭 강사" readOnly hidden />
        <label className="field">
          <span className="field-label">비밀번호</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={!password || busy}>
          {busy ? <LoaderCircle size={18} className="spin" /> : <LockKeyhole size={18} />}
          로그인
        </button>
        <a className="join-foot" href="/">
          연수생 입장 화면으로
        </a>
      </form>
    </div>
  );
}
