import { AlertCircle, ArrowRight, CheckCircle2, ExternalLink, Info, Loader2, RotateCw } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useTranslation } from '@/i18n/useI18n';
import { releaseNotesBridge, type ReleaseNotes } from '@/lib/releaseNotes';
import { saveUpdateDraft } from '@/lib/uiCheckpoint';
import { downloadMetrics, formatBytes, formatDownloadSpeed, formatRemainingTime, type DownloadProgress } from '@/lib/updateDownload';

const NotesView = lazy(() => import('@/components/updates/ReleaseNotesView'));
type Status = 'available' | 'downloading' | 'ready' | 'error' | 'manual';
type State = DownloadProgress & { version: string; platform: string; status: Status; percent?: number; message?: string | null; releaseNotes?: ReleaseNotes | null };
type Bridge = { getRequiredUpdate: () => State | null; onRequiredUpdate: (cb: (value: State | null) => void) => () => void; updateAction: (action: string) => Promise<unknown>; getAppVersion?: () => string };
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;

function readAppVersion() {
  try { const value = bridge()?.getAppVersion?.(); return typeof value === 'string' && value ? value : null; }
  catch { return null; }
}

/** Phase shown to the user; a download that has not reported any bytes yet is still "preparing". */
type Phase = 'preparing' | 'downloading' | 'ready' | 'error' | 'manual';
function phaseOf(state: State): Phase {
  if (state.status === 'available') return 'preparing';
  if (state.status === 'downloading') {
    const started = (state.percent ?? 0) > 0 || (state.transferredBytes ?? 0) > 0 || state.progressAt != null;
    return started ? 'downloading' : 'preparing';
  }
  return state.status;
}

function VersionCell({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return <div className="min-w-0 flex-1">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className={`mt-1 truncate text-lg font-semibold tabular-nums ${highlight ? 'text-primary' : 'text-foreground'}`}><bdi dir="ltr">{value}</bdi></dd>
  </div>;
}

export function RequiredUpdate({ children }: { children: React.ReactNode }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<State | null>(() => bridge()?.getRequiredUpdate?.() ?? null);
  const [currentVersion] = useState(readAppVersion);
  const [now, setNow] = useState(Date.now);
  const downloading = state?.status === 'downloading';
  useEffect(() => {
    if (!downloading) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [downloading]);
  useEffect(() => {
    const unsubscribe = bridge()?.onRequiredUpdate?.(next => {
      // 更新页会卸载输入框，重启后也要还在：趁它还挂着先存下没发出的文字。
      if (next) saveUpdateDraft();
      setState(next);
    });
    // 订阅后再读一次，覆盖首帧与订阅之间返回的更新结果。
    setState(bridge()?.getRequiredUpdate?.() ?? null);
    return unsubscribe;
  }, []);
  if (!state) return <>{children}</>;
  const phase = phaseOf(state);
  const percent = Math.min(100, Math.max(0, Number.isFinite(state.percent) ? state.percent! : 0));
  const { speed, seconds } = downloadMetrics(state, now);
  const language = i18n.resolvedLanguage || i18n.language;
  const transferred = formatBytes(state.transferredBytes, language), total = formatBytes(state.totalBytes, language);
  const action = (name: string) => void bridge()?.updateAction(name);
  const retryNotes = async () => {
    const version = state.version;
    try {
      const notes = await releaseNotesBridge()?.getReleaseNotes?.(version);
      if (notes) setState(current => current?.version === version ? { ...current, releaseNotes: notes } : current);
    } catch { /* Keep download progress and allow another notes retry. */ }
  };
  const showNotes = state.releaseNotes?.version === state.version;

  return <div data-required-update={phase} className="fixed inset-0 z-[300] overflow-y-auto bg-background" role="alertdialog" aria-modal="true" aria-labelledby="required-update-title" aria-describedby="required-update-summary">
    {/* 顶部留出窗口拖动区域（macOS 红绿灯所在行）。 */}
    <div className="app-drag fixed inset-x-0 top-0 h-10" aria-hidden="true" />
    <main className="app-no-drag mx-auto flex min-h-full w-full max-w-[640px] flex-col justify-center gap-5 px-8 py-12">
      <header className="flex items-start gap-4">
        <img src="/icon.png" alt="" width={56} height={56} draggable={false} className="size-14 shrink-0 rounded-[14px] shadow-sm" />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 id="required-update-title" className="text-[22px] font-semibold leading-7 tracking-tight text-foreground">{t('requiredUpdate.title')}</h1>
            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium leading-4 text-muted-foreground">{t('requiredUpdate.badge')}</span>
          </div>
          <p id="required-update-summary" className="mt-1.5 text-sm leading-6 text-muted-foreground">{t(`requiredUpdate.summary.${phase}`, { version: state.version })}</p>
        </div>
      </header>

      <dl className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-4" aria-label={t('requiredUpdate.versionsLabel')}>
        <VersionCell label={t('requiredUpdate.currentVersion')} value={currentVersion ?? '—'} />
        <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <VersionCell label={t('requiredUpdate.newVersion')} value={state.version} highlight />
      </dl>

      <section aria-live="polite" className="space-y-3">
        {phase === 'preparing' && <div className="flex items-center gap-3 rounded-2xl bg-muted/50 px-5 py-4 text-sm">
          <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
          <span className="text-foreground">{t('requiredUpdate.preparing')}</span>
        </div>}

        {phase === 'downloading' && <div className="space-y-3 rounded-2xl bg-muted/50 px-5 py-4">
          <div className="flex items-baseline justify-between gap-4 text-sm">
            <span className="font-medium text-foreground">{t('requiredUpdate.downloadLabel')}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {transferred && total ? <bdi dir="ltr">{transferred} / {total}</bdi> : null}
              <span className="ml-3 font-semibold text-foreground">{Math.round(percent)}%</span>
            </span>
          </div>
          <Progress
            value={percent}
            aria-label={t('requiredUpdate.downloadLabel')}
            className="h-2 rounded-full bg-foreground/10 [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-primary [&_[data-slot=progress-indicator]]:transition-transform [&_[data-slot=progress-indicator]]:duration-300 [&_[data-slot=progress-indicator]]:ease-out [&_[data-slot=progress-indicator]]:motion-reduce:transition-none"
          />
          <dl className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-xs text-muted-foreground">
            <div className="flex items-baseline gap-2">
              <dt>{t('requiredUpdate.speedLabel')}</dt>
              <dd className="tabular-nums text-foreground"><bdi dir="ltr">{formatDownloadSpeed(speed, language)}</bdi></dd>
            </div>
            <div className="flex items-baseline gap-2">
              <dt>{t('requiredUpdate.remainingLabel')}</dt>
              <dd className="tabular-nums text-foreground"><bdi>{seconds === null ? t('requiredUpdate.estimating') : formatRemainingTime(seconds, language)}</bdi></dd>
            </div>
          </dl>
        </div>}

        {phase === 'ready' && <div className="flex items-start gap-3 rounded-2xl border border-emerald-600/20 bg-emerald-500/8 px-5 py-4 dark:border-emerald-400/20 dark:bg-emerald-400/10">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <div className="min-w-0 text-sm leading-6">
            <p className="font-medium text-foreground">{t('requiredUpdate.readyTitle')}</p>
            <p className="text-muted-foreground">{t('requiredUpdate.readyBody', { version: state.version })}</p>
          </div>
        </div>}

        {phase === 'error' && <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/20 bg-destructive-soft px-5 py-4">
          <AlertCircle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <div className="min-w-0 space-y-1 text-sm leading-6">
            <p className="font-medium text-destructive">{t('requiredUpdate.errorTitle')}</p>
            <p className="text-muted-foreground">{t('requiredUpdate.error')}</p>
            {state.platform === 'darwin' && <p className="text-muted-foreground">{t('requiredUpdate.macHint')}</p>}
          </div>
        </div>}

        {phase === 'manual' && <div className="flex items-start gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/8 px-5 py-4 dark:border-amber-400/20 dark:bg-amber-400/10">
          <Info className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <div className="min-w-0 space-y-1 text-sm leading-6">
            <p className="font-medium text-foreground">{t('requiredUpdate.manualTitle')}</p>
            <p className="whitespace-pre-line text-muted-foreground">{state.message || t('requiredUpdate.manualHint')}</p>
          </div>
        </div>}
      </section>

      {showNotes && <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{t('releaseNotes.loading')}</p>}>
        <NotesView notes={state.releaseNotes!} onRetry={() => void retryNotes()} heading={t('requiredUpdate.notesTitle')} maxHeight="max-h-[min(30dvh,260px)]" />
      </Suspense>}

      <footer className="flex items-center justify-between gap-3 border-t border-border pt-5">
        <Button variant="ghost" onClick={() => action('quit')} className="h-9 px-3 text-muted-foreground">{t('requiredUpdate.quit')}</Button>
        <div className="flex items-center gap-2">
          {phase === 'error' && <Button variant="outline" onClick={() => action('download')} className="h-9 px-4"><ExternalLink aria-hidden="true" />{t('requiredUpdate.download')}</Button>}
          {phase === 'error' && <Button autoFocus onClick={() => action('retry')} className="h-9 px-4"><RotateCw aria-hidden="true" />{t('requiredUpdate.retry')}</Button>}
          {phase === 'manual' && <Button autoFocus onClick={() => action('download')} className="h-9 px-4"><ExternalLink aria-hidden="true" />{t('requiredUpdate.download')}</Button>}
          {phase === 'ready' && <Button autoFocus onClick={() => action('install')} className="h-9 px-4">{t('requiredUpdate.install')}</Button>}
          {(phase === 'preparing' || phase === 'downloading') && <Button disabled className="h-9 px-4">{t('requiredUpdate.installAfterDownload')}</Button>}
        </div>
      </footer>
    </main>
  </div>;
}
