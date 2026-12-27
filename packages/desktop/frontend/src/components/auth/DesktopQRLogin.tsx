import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';

import appleLogo from '@/assets/providers/login-Apple.svg';
import githubLogo from '@/assets/providers/login-GitHub.svg';
import googleLogo from '@/assets/providers/login-Google.png';
import qqLogo from '@/assets/providers/login-QQ.png';
import { useTranslation } from '@/i18n/useI18n';
import { AuthFlowError, authRequest, type AuthProfile } from '@/lib/authFlow';
import { getToken } from '@/utils/authStore';

export const providers = {
  apple: { name: 'Apple', icon: appleLogo },
  google: { name: 'Google', icon: googleLogo },
  github: { name: 'GitHub', icon: githubLogo },
  qq: { name: 'QQ', icon: qqLogo },
} as const;

export type Provider = keyof typeof providers;

type Challenge = { deviceToken: string; qr: string; code: string; expiresAt: number };
type Poll = { status: 'pending' | 'expired' } | { status: 'approved'; token: string };
type Finish = (profile: AuthProfile, signal: AbortSignal, initialToken: string | null) => Promise<void>;

export function DesktopQRLogin({ finish, provider }: { finish: Finish; /** QQ gives browsers no way in without a website app of its own, so the phone confirms it. */ provider?: 'qq' }) {
  const { t } = useTranslation();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [renew, setRenew] = useState(0);
  const [state, setState] = useState<'loading' | 'waiting' | 'expired' | 'error'>('loading');
  const onFinish = useRef(finish);
  useEffect(() => { onFinish.current = finish; }, [finish]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const initialToken = getToken();
    let timer: number | undefined;

    function later(action: () => void) {
      if (!signal.aborted) timer = window.setTimeout(action, 2000);
    }

    async function poll(flow: Challenge) {
      if (signal.aborted) return;
      if (Date.now() >= flow.expiresAt) {
        setState('expired');
        return;
      }
      try {
        const response = await authRequest<Poll>('/auth/desktop-qr/poll', { deviceToken: flow.deviceToken }, { signal });
        if (response.status === 'expired') {
          setState('expired');
        } else if (response.status === 'approved') {
          const profile = await authRequest<Omit<AuthProfile, 'token'> & { banned?: boolean }>('/auth/me', undefined, { signal, token: response.token });
          if (profile.banned) throw new Error('ACCOUNT_BANNED');
          await onFinish.current({ ...profile, token: response.token }, signal, initialToken);
        } else {
          later(() => void poll(flow));
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof AuthFlowError && error.code === 'network') later(() => void poll(flow));
        else setState('error');
      }
    }

    void authRequest<Challenge>('/auth/desktop-qr/start', provider ? {provider} : {}, { signal }).then(flow => {
      if (signal.aborted) return;
      setChallenge(flow);
      setState('waiting');
      later(() => void poll(flow));
    }).catch(() => { if (!signal.aborted) setState('error'); });

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [renew, provider]);

  return (
    <>
      <h2>{provider ? t('authFlow.providerLogin', {provider:providers[provider].name}) : t('authFlow.qrLogin')}</h2>
      {provider
        ? <><ol className="tora-auth-steps"><li>{t('authFlow.qqStepSignIn')}</li><li>{t('authFlow.qqStepScan')}</li></ol><p className="tora-auth-description">{t('authFlow.qqNotWithQQ')}</p></>
        : <p className="tora-auth-description">{t('authFlow.qrInstructions')}</p>}
      {state === 'waiting' && challenge && (
        <div className="tora-auth-appear tora-auth-qr">
          <QRCodeSVG value={challenge.qr} size={176} marginSize={2} title={t('authFlow.qrLogin')} />
          <p>{t('authFlow.qrMatch')}</p>
          <output dir="ltr">{challenge.code}</output>
        </div>
      )}
      {state === 'loading' && <p role="status" className="tora-auth-waiting tora-auth-appear">{t('authFlow.working')}</p>}
      {state === 'expired' && <p role="status" className="tora-auth-description tora-auth-appear">{t('authFlow.qrExpired')}</p>}
      {state === 'error' && <p role="alert" className="tora-auth-error">{t('authFlow.errors.request_failed')}</p>}
      {(state === 'expired' || state === 'error') && (
        <button className="tora-auth-secondary tora-auth-appear" type="button" onClick={() => { setState('loading'); setChallenge(null); setRenew(value => value + 1); }}>
          {t('authFlow.qrRefresh')}
        </button>
      )}
    </>
  );
}
