/**
 * Signing in and signing up, the same screen for Covey Desktop and the web chat. The two differ in lib/signInPlatform
 * (which passkey window there is, and whether the browser is this one) and in the web's link to the desktop app.
 */
import { ArrowLeft, Camera, Download, Eye, EyeOff, KeyRound, LoaderCircle, QrCode } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { DesktopQRLogin, providers, type Provider } from './DesktopQRLogin';
import { SignInFlock } from './SignInFlock';
import { motionLevel, SignInCard, useLeavingPicture, type MotionLevel } from './signInMotion';
import { CoveyMark } from '@/components/brand/CoveyMark';
import { LanguagePopover } from '@/components/dialog/LanguagePopover';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { useTranslation } from '@/i18n/useI18n';
import { AuthFlowError, authRequest, type AuthProfile } from '@/lib/authFlow';
import { fileToAvatar } from '@/lib/avatarImage';
import { formatReturnCode, openInBrowser, RETURN_CODE } from '@/lib/browserHandoff';
import { nativePasskeysAvailable, runPasskeyFlow, suggestPasskeyAfterSignIn } from '@/lib/passkeys';
import { knownProviders, leaveForProvider, providersInBrowser, returningSignIn, signInInBrowser, type ProviderResult, type WebProvider } from '@/lib/providerSignIn';
import { coveyLink } from '@/lib/remoteContentState';
import { signInClient } from '@/lib/signInPlatform';
import { getToken, type AuthCommitOperation } from '@/utils/authStore';
import './login-surface.css';

type Stage = 'entry' | 'qr' | 'browser' | 'password' | 'signupPassword' | 'resetEmail' | 'code' | 'resetPassword' | 'profile';
/** How deep each step is, so going on and going back move in opposite directions. */
const DEPTH: Record<Stage, number> = { entry: 0, qr: 1, browser: 1, password: 1, signupPassword: 1, resetEmail: 2, code: 3, resetPassword: 4, profile: 2 };
type Intent = 'login' | 'signup' | 'reset';
type Method = Provider | 'passkey' | 'qr' | 'email';
/** What is happening in the browser or in the system's window while Covey waits. */
type Waiting = { method: WebProvider | 'passkey'; url?: string; native?: boolean; submitCode?: (code: string) => void; needsCode?: boolean; returned?: boolean };

const SITE = 'https://cogniticteam.com';
/** A phone cannot scan its own screen, so ways that end in a QR code are left out there. */
const onPhone = () => window.matchMedia('(pointer: coarse) and (max-width: 899px)').matches;
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validUsername = (value: string) => /^[\p{L}\p{N}_-]{2,32}$/u.test(value);

const LAST_METHOD = 'covey-last-sign-in';
const readLastMethod = () => { try { return localStorage.getItem(LAST_METHOD); } catch { return null; } };
const TERMS_ACCEPTANCE_KEY = 'tora:first-use-consent:v1';
function rememberSignIn(method: Method) {
	try {
		localStorage.setItem(LAST_METHOD, method);
		// Signing in is the agreement shown under the form; keep a local record of when it happened.
		localStorage.setItem(TERMS_ACCEPTANCE_KEY, JSON.stringify({ terms: true, privacy: true, crossBorder: true, acceptedAt: new Date().toISOString(), via: 'sign-in' }));
	} catch { /* Storage can be unavailable; signing in still counts. */ }
}

// ---- Parts ----

function Field({ label, value, onChange, password = false, badge, ...props }: { label: string; value: string; onChange: (value: string) => void; password?: boolean; badge?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
	const [show, setShow] = useState(false), { t } = useTranslation();
	return <div className="tora-auth-field">
		<input {...props} aria-label={label} placeholder={label} value={value} onChange={event => onChange(event.target.value)} type={password && !show ? 'password' : props.type ?? 'text'} spellCheck={false} />
		{password && <button type="button" className="tora-auth-eye" aria-label={t(show ? 'settings.account.hidePassword' : 'settings.account.showPassword')} onClick={() => setShow(value => !value)}>{show ? <EyeOff /> : <Eye />}</button>}
		{badge && <span className="tora-auth-badge">{badge}</span>}
	</div>;
}

/** Never disabled for a missing or wrong entry: pressing it says what to change. */
function Submit({ label, busy }: { label: string; busy: boolean }) {
	return <button type="submit" className="tora-auth-primary" disabled={busy} aria-busy={busy || undefined}>{busy && <LoaderCircle className="tora-auth-spinner" aria-hidden="true" />}<span>{label}</span></button>;
}

function Choice({ icon, label, badge, onClick }: { icon: React.ReactNode; label: string; badge?: string; onClick: () => void }) {
	return <button type="button" className="tora-auth-secondary" onClick={onClick}>{icon}<span>{label}</span>{badge && <span className="tora-auth-badge">{badge}</span>}</button>;
}
const providerIcon = (id: Provider) => <img width={18} height={18} src={providers[id].icon} alt="" className={id === 'apple' || id === 'github' ? 'tora-auth-mono' : undefined} />;

function LegalLine({ level, children }: { level: MotionLevel; children: React.ReactNode }) {
	const ref = useLeavingPicture<HTMLParagraphElement>(level);
	return <p ref={ref} className="tora-auth-legal tora-auth-appear" data-auth-follow="">{children}</p>;
}

/** Name and photo of a new account. */
function ProfileFields({ username, avatar, onUsername, onAvatar, onInvalidAvatar }: { username: string; avatar: string; onUsername: (value: string) => void; onAvatar: (value: string) => void; onInvalidAvatar: () => void }) {
	const { t } = useTranslation(), input = useRef<HTMLInputElement>(null), rule = useId();
	const pick = async (file: File | undefined) => { if (!file) return; try { onAvatar(await fileToAvatar(file)); } catch { onInvalidAvatar(); } };
	const label = t(avatar ? 'authFlow.avatarChange' : 'authFlow.avatarChoose');
	return <>
		<div className="tora-auth-avatar">
			<button type="button" className="tora-auth-avatar-pick" data-testid="signup-avatar" aria-label={label} onClick={() => input.current?.click()}>
				{avatar ? <img className="tora-auth-appear" src={avatar} alt="" width={56} height={56} /> : <Camera aria-hidden="true" />}
			</button>
			<div><span>{t('authFlow.avatar')}</span><button type="button" className="tora-auth-link" onClick={() => input.current?.click()}>{label}</button></div>
			<input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void pick(file); }} />
		</div>
		<Field label={t('authFlow.username')} value={username} onChange={onUsername} autoComplete="username" autoCapitalize="off" autoCorrect="off" aria-describedby={rule} />
		<p id={rule} className="tora-auth-rule" data-valid={validUsername(username.trim())}>{t('authFlow.errors.invalid_username')}</p>
	</>;
}

// ---- The screen ----

export function AuthFlow({ onAuthenticated }: { onAuthenticated: (profile: AuthProfile, operation: AuthCommitOperation) => Promise<void> | void }) {
	const motionSettings = useMotionSettings(), level = motionLevel(motionSettings);
	const { t, i18n } = useTranslation(), copy = (key: string, values?: Record<string, unknown>) => t(`authFlow.${key}`, values);
	const [stage, setStage] = useState<Stage>('entry'), [intent, setIntent] = useState<Intent>('login');
	const [viaQQ, setViaQQ] = useState(false), [offered, setOffered] = useState(knownProviders);
	const [account, setAccount] = useState(''), [password, setPassword] = useState(''), [code, setCode] = useState(''), [resetToken, setResetToken] = useState('');
	const [username, setUsername] = useState(''), [avatar, setAvatar] = useState('');
	const [registration, setRegistration] = useState<{ token: string; method: WebProvider } | null>(null);
	const [waiting, setWaiting] = useState<Waiting | null>(null), [returnCode, setReturnCode] = useState(''), [codeRejected, setCodeRejected] = useState(false);
	const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
	const [cooldown, setCooldown] = useState(0), sentTo = useRef('');
	const [lastMethod] = useState(readLastMethod), [phone] = useState(onPhone);
	const pending = useRef<AbortController | null>(null);

	useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
	useEffect(() => { let alive = true; void providersInBrowser().then(value => { if (alive) setOffered(value); }, () => { /* pressing a button says what is wrong */ }); return () => { alive = false; }; }, []);
	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = window.setInterval(() => setCooldown(value => Math.max(0, value - 1)), 1000);
		return () => window.clearInterval(timer);
	}, [cooldown]);

	// A step can appear while its fields are still switched off, and then autofocus does nothing.
	const fields = useRef<HTMLFieldSetElement>(null);
	useEffect(() => {
		if (busy || document.activeElement !== document.body || (stage === 'entry' && phone)) return;
		fields.current?.querySelector<HTMLInputElement>('input:not(.sr-only, [type=file])')?.focus();
	}, [busy, stage, phone]);

	const move = (next: Stage) => { setStage(next); setError(null); setNotice(null); };
	const action = async (run: (signal: AbortSignal) => Promise<void>) => {
		if (pending.current) return;
		const controller = new AbortController();
		pending.current = controller; setBusy(true); setError(null); setNotice(null);
		try { await run(controller.signal); }
		catch (cause) { if (!controller.signal.aborted && (cause as Error)?.name !== 'AbortError') setError(cause instanceof AuthFlowError ? cause.code : 'network'); }
		finally { if (pending.current === controller) { pending.current = null; setBusy(false); } }
	};
	const leave = () => {
		pending.current?.abort(); pending.current = null;
		setBusy(false); setPassword(''); setUsername(''); setAvatar(''); setCode(''); setResetToken(''); setRegistration(null); setWaiting(null);
		move('entry');
	};
	const back = () => { if (stage === 'code' && intent !== 'login') move(intent === 'reset' ? 'resetEmail' : 'signupPassword'); else leave(); };

	const finish = async (profile: AuthProfile, signal: AbortSignal, initialToken: string | null, method: Method) => {
		if (signal.aborted || getToken() !== initialToken) throw new DOMException('Canceled', 'AbortError');
		if (typeof profile.token !== 'string' || !profile.token || typeof profile.email !== 'string') throw new AuthFlowError('request_failed');
		// Anyone who just signed in another way is offered a passkey once the app opens.
		if (method !== 'passkey') suggestPasskeyAfterSignIn(profile.email);
		rememberSignIn(method);
		try { await onAuthenticated(profile, { id: crypto.randomUUID(), signal, initialToken }); }
		catch (cause) { if (signal.aborted) throw cause; throw new AuthFlowError('request_failed'); }
	};
	const finishWithToken = async (token: string, signal: AbortSignal, initialToken: string | null, method: Method) => {
		const profile = await authRequest<Omit<AuthProfile, 'token'>>('/auth/me', undefined, { signal, token });
		await finish({ ...profile, token }, signal, initialToken, method);
	};

	// Email, password and codes
	const sendCode = async (purpose: Intent, signal: AbortSignal) => {
		if (!validEmail(account.trim())) throw new AuthFlowError('invalid_email');
		const recipient = purpose + ':' + account.trim().toLowerCase();
		const enterCode = () => { setIntent(purpose); setCode(''); move('code'); };
		// Went back and came again: the code that is already in the inbox still works.
		if (cooldown > 0 && sentTo.current === recipient) return enterCode();
		try { await authRequest('/auth/email-code', { email: account.trim(), purpose }, { signal }); }
		catch (cause) { if (cause instanceof AuthFlowError && cause.code === 'email_cooldown') enterCode(); throw cause; }
		sentTo.current = recipient; setCooldown(60); enterCode();
	};
	const requestCode = (purpose: Intent) => void action(signal => sendCode(purpose, signal));
	const checkPassword = () => { if (password.length < 8 || password.length > 128) throw new AuthFlowError('invalid_password'); };
	const checkProfile = () => { if (!avatar) throw new AuthFlowError('avatar_required'); if (!validUsername(username.trim())) throw new AuthFlowError('invalid_username'); };
	const lookup = () => void action(async signal => {
		const value = account.trim();
		if (!value) throw new AuthFlowError('invalid_email');
		const { registered } = await authRequest<{ registered: boolean }>('/auth/check', { account: value }, { signal });
		if (!registered && !validEmail(value)) throw new AuthFlowError('account_not_found');
		setIntent(registered ? 'login' : 'signup'); setPassword(''); setUsername('');
		move(registered ? 'password' : 'signupPassword');
	});
	const signInPassword = () => void action(async signal => {
		if (!password) throw new AuthFlowError('password_missing');
		const initialToken = getToken();
		await finish(await authRequest<AuthProfile>('/auth/login', { account: account.trim(), password }, { signal }), signal, initialToken, 'email');
	});
	const verifyCode = () => void action(async signal => {
		const initialToken = getToken(), email = account.trim();
		if (code.length !== 6) throw new AuthFlowError('code_missing');
		if (intent === 'signup') checkProfile();
		if (intent === 'reset') {
			const result = await authRequest<{ resetToken: string }>('/auth/reset-verify', { email, code }, { signal });
			setResetToken(result.resetToken); setPassword(''); move('resetPassword');
			return;
		}
		const profile = intent === 'signup'
			? await authRequest<AuthProfile>('/auth/signup', { email, code, password, username: username.trim(), avatar }, { signal })
			: await authRequest<AuthProfile>('/auth/email-login', { email, code }, { signal });
		await finish(profile, signal, initialToken, 'email');
	});
	const startSignUp = () => void action(async signal => { checkPassword(); await sendCode('signup', signal); });
	// Someone who signs in by username has to say which address the code goes to.
	const forgotPassword = () => { if (validEmail(account.trim())) return requestCode('reset'); setAccount(''); move('resetEmail'); };
	const resetPassword = () => void action(async signal => {
		checkPassword();
		await authRequest('/auth/reset-password', { email: account.trim(), password, resetToken }, { signal });
		setPassword(''); setCode(''); setResetToken(''); move('password'); setNotice(copy('passwordReset'));
	});

	// Google, Apple, GitHub, QQ and passkeys
	const wait = (value: Waiting) => { setWaiting(value); setReturnCode(''); setCodeRejected(false); move('browser'); };
	const update = (value: Partial<Waiting>) => setWaiting(current => current && { ...current, ...value });
	const handoff = { onAwaitingCode: () => update({ needsCode: true }), onCodeRejected: () => { setCodeRejected(true); setReturnCode(''); } };
	const finishProvider = async (result: ProviderResult, provider: WebProvider, signal: AbortSignal, initialToken: string | null) => {
		if ('token' in result) return finishWithToken(result.token, signal, initialToken, provider);
		setRegistration({ token: result.registration_token, method: provider }); setUsername(''); setAvatar(''); move('profile');
	};
	const chooseProvider = (provider: WebProvider) => void action(async signal => {
		if (signInClient === 'web') return leaveForProvider(provider, i18n.language, signal);
		const initialToken = getToken();
		wait({ method: provider });
		const result = await signInInBrowser({ provider, language: i18n.language, signal, ...handoff, onStarted: flow => update({ url: flow.url, submitCode: flow.submitCode }) });
		await finishProvider(result, provider, signal, initialToken);
	});
	const signInPasskey = () => void action(async signal => {
		const initialToken = getToken();
		wait({ method: 'passkey', native: nativePasskeysAvailable() });
		const result = await runPasskeyFlow({ purpose: 'login', language: i18n.language, signal, ...handoff, onStarted: flow => update({ url: flow.url, native: flow.mode === 'native', submitCode: flow.submitCode }) });
		if (typeof result.token !== 'string') throw new AuthFlowError('passkey_failed');
		await finishWithToken(result.token, signal, initialToken, 'passkey');
	});
	const completeProfile = () => void action(async signal => {
		if (!registration) return;
		checkProfile();
		const initialToken = getToken();
		const { token } = await authRequest<{ token: string }>('/auth/federated/register', { registration_token: registration.token, username: username.trim(), avatar }, { signal });
		await finishWithToken(token, signal, initialToken, registration.method);
	});
	// The web chat comes back from the provider with a fresh page.
	useEffect(() => {
		const returned = returningSignIn();
		if (!returned) return;
		const initialToken = getToken();
		wait({ method: returned.provider, returned: true });
		void action(async signal => finishProvider(await returned.finish(signal), returned.provider, signal, initialToken));
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
	}, []);

	// ---- What each step shows ----

	const badge = (method: Method) => lastMethod === method ? copy('lastUsed') : undefined;
	const external = (href: string, label: string) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
	const legal = <>{copy('legal')} {external(coveyLink('terms'), copy('terms'))}{copy('listSeparator')}{external(coveyLink('privacy'), copy('privacy'))} {copy('and')} {external(SITE + '/#cross-border', copy('crossBorder'))}</>;
	const errorKey = error === 'network' && !navigator.onLine ? 'offline' : error;
	const message = <>
		{errorKey && <p className="tora-auth-error" role="alert">{copy(`errors.${errorKey}`, { defaultValue: copy('errors.request_failed') })}{errorKey === 'account_unavailable' && <> {external(coveyLink('appeal'), copy('appeal'))}</>}</p>}
		{notice && <p role="status" className="tora-auth-notice">{notice}</p>}
	</>;
	const identity = <p className="tora-auth-identity"><span dir="auto">{account.trim()}</span><button type="button" className="tora-auth-link" onClick={leave}>{copy('edit')}</button></p>;
	const name = waiting && (waiting.method === 'passkey' ? '' : providers[waiting.method].name);
	const submit = (event: React.FormEvent, run: () => void) => { event.preventDefault(); if (!busy) run(); };

	const content = stage === 'entry'
		? <form onSubmit={event => submit(event, lookup)}>
			{offered.google && <Choice icon={providerIcon('google')} label={copy('providerLogin', { provider: 'Google' })} badge={badge('google')} onClick={() => chooseProvider('google')} />}
			{offered.apple && <Choice icon={providerIcon('apple')} label={copy('providerLogin', { provider: 'Apple' })} badge={badge('apple')} onClick={() => chooseProvider('apple')} />}
			<div className="tora-auth-more">
				{offered.github && <Choice icon={providerIcon('github')} label="GitHub" badge={badge('github')} onClick={() => chooseProvider('github')} />}
				{!phone && <Choice icon={providerIcon('qq')} label="QQ" badge={badge('qq')} onClick={() => { setViaQQ(true); move('qr'); }} />}
				<Choice icon={<KeyRound aria-hidden="true" />} label={copy('passkey.short')} badge={badge('passkey')} onClick={signInPasskey} />
				{!phone && <Choice icon={<QrCode aria-hidden="true" />} label={copy('qrLogin')} badge={badge('qr')} onClick={() => { setViaQQ(false); move('qr'); }} />}
			</div>
			<div className="tora-auth-or">{copy('or')}</div>
			<Field label={copy('email')} value={account} onChange={setAccount} badge={badge('email')} autoComplete="username webauthn" autoCapitalize="off" autoCorrect="off" inputMode="email" autoFocus={!window.matchMedia('(pointer: coarse)').matches} />
			{message}
			<Submit label={copy('continueEmail')} busy={busy} />
		</form>
		: stage === 'qr' ? <DesktopQRLogin finish={(profile, signal, initialToken) => finish(profile, signal, initialToken, viaQQ ? 'qq' : 'qr')} provider={viaQQ ? 'qq' : undefined} />
		: stage === 'browser' ? waiting && <>
			<h2>{waiting.method === 'passkey' ? copy('passkey.loginTitle') : copy('providerLogin', { provider: name })}</h2>
			{busy && !waiting.returned && <p className="tora-auth-description">{copy(waiting.needsCode ? 'passkey.codeDescription' : waiting.native ? 'passkey.nativeDescription' : waiting.method === 'passkey' ? 'passkey.loginDescription' : 'browserDescription', { provider: name })}</p>}
			{busy && waiting.needsCode && <form className="tora-auth-return-code tora-auth-appear" onSubmit={event => { event.preventDefault(); const complete = RETURN_CODE.test(returnCode); setCodeRejected(!complete); if (complete) waiting.submitCode?.(returnCode); }}>
				<Field label={copy('passkey.code')} value={returnCode} onChange={value => { setCodeRejected(false); setReturnCode(formatReturnCode(value)); }} autoComplete="one-time-code" autoCapitalize="characters" maxLength={9} autoFocus dir="ltr" />
				{codeRejected && <p className="tora-auth-error" role="alert">{copy('passkey.codeWrong')}</p>}
				<Submit label={copy('continue')} busy={false} />
			</form>}
			{busy && !waiting.needsCode && <p className="tora-auth-waiting tora-auth-appear" role="status"><LoaderCircle className="tora-auth-spinner" aria-hidden="true" />{copy(waiting.returned ? 'signingIn' : waiting.native ? 'passkey.nativeWaiting' : 'passkey.waiting')}</p>}
			{message}
			{busy
				? !waiting.native && waiting.url && <button type="button" className="tora-auth-secondary" onClick={() => openInBrowser(waiting.url!)}>{copy('passkey.reopen')}</button>
				: <button type="button" className="tora-auth-primary" onClick={() => waiting.method === 'passkey' ? signInPasskey() : chooseProvider(waiting.method)}>{copy('passkey.retry')}</button>}
		</>
		: stage === 'password' ? <form onSubmit={event => submit(event, signInPassword)}>
			<h2>{copy('passwordTitle')}</h2>{identity}
			{/* Tells password managers whose password this is. */}<input className="sr-only" tabIndex={-1} aria-hidden="true" name="username" autoComplete="username" value={account.trim()} readOnly />
			<Field label={copy('password')} value={password} onChange={setPassword} password autoComplete="current-password" maxLength={128} autoFocus />
			<button type="button" className="tora-auth-link tora-auth-forgot" onClick={forgotPassword}>{copy('forgotPassword')}</button>
			{message}
			<Submit label={copy('continue')} busy={busy} />
			<button type="button" className="tora-auth-secondary" onClick={() => requestCode('login')}>{copy('codeLogin')}</button>
		</form>
		: stage === 'resetEmail' ? <form onSubmit={event => submit(event, () => requestCode('reset'))}>
			<h2>{copy('resetEmailTitle')}</h2>
			<p className="tora-auth-description">{copy('resetEmailDescription')}</p>
			<Field label={copy('resetEmail')} value={account} onChange={setAccount} autoComplete="email" autoCapitalize="off" autoCorrect="off" inputMode="email" autoFocus />
			{message}
			<Submit label={copy('sendCode')} busy={busy} />
		</form>
		: stage === 'signupPassword' || stage === 'resetPassword' ? <form onSubmit={event => submit(event, stage === 'resetPassword' ? resetPassword : startSignUp)}>
			<h2>{copy(stage === 'resetPassword' ? 'resetTitle' : 'createPasswordTitle')}</h2>{identity}
			<Field label={copy('password')} value={password} onChange={setPassword} password autoComplete="new-password" maxLength={128} autoFocus />
			<p className="tora-auth-rule" data-valid={password.length >= 8}>{copy('minimumPassword', { count: 8 })}</p>
			{message}
			<Submit label={copy(stage === 'resetPassword' ? 'resetSubmit' : 'continue')} busy={busy} />
		</form>
		: stage === 'code' ? <form onSubmit={event => submit(event, verifyCode)}>
			<h2>{copy('codeTitle')}</h2>
			<p className="tora-auth-description">{copy('codeDescription', { email: account.trim() })}</p>
			<Field label={copy('code')} value={code} onChange={value => setCode(value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus />
			{intent === 'signup' && <ProfileFields username={username} avatar={avatar} onUsername={setUsername} onAvatar={value => { setAvatar(value); setError(null); }} onInvalidAvatar={() => setError('invalid_avatar')} />}
			{message}
			<Submit label={copy('continue')} busy={busy} />
			<button type="button" className="tora-auth-link tora-auth-resend" disabled={cooldown > 0} onClick={() => requestCode(intent)}>{cooldown > 0 ? copy('resendIn', { seconds: cooldown }) : copy('resend')}</button>
		</form>
		: <form onSubmit={event => submit(event, completeProfile)}>
			<h2>{copy('signupTitle')}</h2>
			<p className="tora-auth-description">{copy('profileDescription')}</p>
			<ProfileFields username={username} avatar={avatar} onUsername={setUsername} onAvatar={value => { setAvatar(value); setError(null); }} onInvalidAvatar={() => setError('invalid_avatar')} />
			{message}
			{error === 'registration_expired' || error === 'identity_registered'
				? <button type="button" className="tora-auth-primary" onClick={leave}>{copy('startAgain')}</button>
				: <Submit label={copy('createAccount')} busy={busy} />}
		</form>;
	return <main className="app-drag tora-auth-flow" data-motion={motionSettings.effective} data-page-motion={motionSettings.pageEnabled} dir={i18n.language === 'ar' ? 'rtl' : undefined}>
		<header className="tora-auth-header">
			<span className="tora-auth-brand"><CoveyMark size={26} />Covey</span>
			<div className="app-no-drag"><LanguagePopover className="tora-auth-language" /></div>
		</header>
		<div className="tora-auth-side">
			<div className="tora-auth-intro" data-step={stage}><h1>{copy('headline')}</h1><p>{copy('subline')}</p></div>
			<SignInCard step={stage} order={DEPTH[stage]} level={level} busy={busy} className="app-no-drag tora-auth-form">
				{stage !== 'entry' && <button type="button" className="tora-auth-back tora-auth-appear" aria-label={copy('back')} onClick={back}><ArrowLeft /></button>}
				<fieldset key={stage} ref={fields} data-auth-step={stage} disabled={busy && stage !== 'browser' && stage !== 'qr'}>{content}</fieldset>
				{busy && stage !== 'browser' && <button type="button" className="tora-auth-link tora-auth-cancel" onClick={() => { pending.current?.abort(); pending.current = null; setBusy(false); }}>{copy('cancel')}</button>}
				<LegalLine level={level}>{legal}</LegalLine>
			</SignInCard>
			<div className="tora-auth-foot">{signInClient === 'web' && <a className="tora-auth-download" href={SITE + '/products/tora/'}><Download aria-hidden="true" />{copy('downloadDesktop')}</a>}</div>
		</div>
		<SignInFlock />
	</main>;
}
