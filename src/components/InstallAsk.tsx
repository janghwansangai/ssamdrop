import { Download, X } from 'lucide-react';
import { useState } from 'react';
import { useInstall, useInstallAsk } from '../lib/install';
import { detectBrowser } from '../lib/platform';

/**
 * 원래 탭(큰 화면): 작은 창에서 [큰 화면에서 설치]를 누르면 여기에 설치 안내를 띄움.
 * (작은 창 = 팝업 창에서는 브라우저가 설치 창을 띄우지 않아서, 일반 탭에서 단추를 한 번 더 누르게 함)
 */
export function InstallAsk({ active }: { active: boolean }) {
  const [asked, done] = useInstallAsk(active);
  const install = useInstall();
  const [browser] = useState(detectBrowser);
  const [busy, setBusy] = useState(false);
  if (!asked) return null;

  const menuHelp =
    browser === 'edge' ? (
      <>
        주소창 오른쪽의 설치 아이콘을 누르거나, <kbd>⋯</kbd> 메뉴 → 앱 → ‘이 사이트를 앱으로 설치’를 눌러요.
      </>
    ) : (
      <>
        주소창 오른쪽의 설치 아이콘을 누르거나, <kbd>⋮</kbd> 메뉴 → ‘앱으로 설치’(또는 ‘전송, 저장, 공유’ 안의 설치)를
        눌러요.
      </>
    );

  return (
    <div className="install-ask" role="dialog" aria-label="쌤드롭 앱으로 설치">
      <span className="install-ask-icon" aria-hidden="true">
        <Download size={18} />
      </span>
      <div className="install-ask-text">
        <b>{install.installed ? '앱으로 설치했어요 ✅' : '쌤드롭을 앱으로 설치해요'}</b>
        <span>
          {install.installed ? (
            <>바탕화면·시작 메뉴의 쌤드롭 아이콘으로 바로 들어올 수 있어요.</>
          ) : install.canPrompt ? (
            <>
              <b>앱으로 설치</b>를 누르고, 뜨는 창에서 <b>설치</b>를 눌러 주세요. 바탕화면·시작 메뉴에 쌤드롭 아이콘이
              생겨요.
            </>
          ) : (
            <>
              {menuHelp} 메뉴에 ‘쌤드롭 열기’가 보이면 이미 설치돼 있어요.
            </>
          )}
        </span>
      </div>
      <div className="install-ask-actions">
        {install.canPrompt && !install.installed && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const ok = await install.prompt();
              setBusy(false);
              if (ok) done();
            }}
          >
            앱으로 설치
          </button>
        )}
        <button type="button" className="nb-icon" aria-label="설치 안내 닫기" title="닫기" onClick={done}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
