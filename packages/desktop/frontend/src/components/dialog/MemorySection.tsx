/**
 * 设置窗口「记忆」板块（Memory 批次6）：
 *   · 顶部两个开关：使用记忆（inject_enabled）/ 自动记忆（auto_save_enabled，不使用记忆时也不保存）
 *   · 记忆列表：项目 / 全局 分组 + kind 徽标 + 来源标签 + 置顶切换
 *   · 搜索（边输入边走服务端评分检索，没有记忆时不显示）、手动新增、行内编辑、两段式删除
 *   · 一键清除（全局 / 项目 / 全部，二次确认）
 * 数据来自 /memories、/memory-config（core 侧 asapi/server.js + memory.js）。
 * 操作后 refetch，不做 SSE 推送（设置面板低频场景足够）。
 */
import { Loader2, Pencil, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { memoryApi, type MemoryConfig, type MemoryRecord } from '@/api';
import { Row } from '@/components/dialog/settings/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { currentFormat } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';

const KINDS = ['profile', 'preference', 'fact', 'pitfall', 'convention'] as const;
type Kind = (typeof KINDS)[number];

const KIND_CLASS: Record<Kind, string> = {
  profile: 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-400',
  preference: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  fact: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  pitfall: 'bg-orange-500/10 text-orange-600 dark:text-orange-400',
  convention: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
};

const asKind = (v: string): Kind => ((KINDS as readonly string[]).includes(v) ? (v as Kind) : 'fact');

function shortPath(p: string): string {
  if (!p) return '';
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.toLocaleDateString(currentFormat(), { month: 'short', day: 'numeric' })} ${hm}`;
}

/** 置顶在前，其余按 updated_at 新→旧 */
const byRecency = (a: MemoryRecord, b: MemoryRecord) => {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return b.updated_at.localeCompare(a.updated_at);
};

function MemoryOrigin({ id }: { id: string }) {
  const { t } = useTranslation();
  const [origin, setOrigin] = useState<{ text: string } | null>();
  const [error, setError] = useState(false);
  const sequence = useRef(0);
  return (
    <details className="mt-2 text-xs text-muted-foreground" onToggle={(event) => {
      const request = ++sequence.current;
      if (!event.currentTarget.open) return;
      setOrigin(undefined);
      setError(false);
      void memoryApi.getOrigin(id)
        .then((result) => { if (request === sequence.current) setOrigin(result.origin); })
        .catch(() => { if (request === sequence.current) setError(true); });
    }}>
      <summary className="w-fit cursor-pointer">{t('settings.memory.origin')}</summary>
      {error ? <p role="status" className="mt-1">{t('settings.memory.originError')}</p>
        : origin === undefined ? <Loader2 className="mt-1 size-3 animate-spin" aria-hidden="true" />
        : origin ? <blockquote className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words border-s ps-2">{origin.text}</blockquote>
        : <p className="mt-1">{t('settings.memory.originMissing')}</p>}
    </details>
  );
}

export function MemorySection() {
  const { t } = useTranslation();

  const [items, setItems] = useState<MemoryRecord[] | null>(null);
  const [cfg, setCfg] = useState<MemoryConfig | null>(null);
  const [qInput, setQInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestSequence = useRef(0);

  // 新增表单
  const [adding, setAdding] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newKind, setNewKind] = useState<Kind>('fact');
  const [newScope, setNewScope] = useState<'global' | 'project'>('global');
  const [newKey, setNewKey] = useState('');

  // 行内编辑
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editKind, setEditKind] = useState<Kind>('fact');

  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearScope, setClearScope] = useState<'all' | 'global' | 'project'>('all');

  const refresh = useCallback(async (q?: string) => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      const query = (q ?? '').trim();
      if (query) params.q = query;
      const [list, config] = await Promise.all([memoryApi.list(params), memoryApi.getConfig()]);
      if (sequence !== requestSequence.current) return;
      setItems(list.memories);
      setCfg(config);
      setAppliedQuery(query);
    } catch {
      // client 对非 2xx 已统一 toast；这里保持面板可重试
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Search as you type; a short pause keeps it to one request per word.
  useEffect(() => {
    if (qInput.trim() === appliedQuery) return;
    const timer = window.setTimeout(() => void refresh(qInput), 250);
    return () => window.clearTimeout(timer);
  }, [qInput, appliedQuery, refresh]);

  const grouped = useMemo(() => {
    const all = items ?? [];
    return {
      project: all.filter((m) => m.scope === 'project').sort(byRecency),
      global: all.filter((m) => m.scope === 'global').sort(byRecency),
    };
  }, [items]);

  const toggleConfig = async (key: 'inject_enabled' | 'auto_save_enabled', v: boolean) => {
    try {
      setCfg(await memoryApi.saveConfig({ [key]: v }));
    } catch { /* toast 已由 client 弹出 */ }
  };

  const submitAdd = async () => {
    const content = newContent.trim();
    if (!content || busy || (newScope === 'project' && !newKey.trim())) return;
    setBusy(true);
    try {
      const r = await memoryApi.add({
        content,
        kind: newKind,
        scope: newScope,
        project_key: newScope === 'project' ? newKey.trim() : '',
      });
      if (r.deduped) toast.success(t('settings.memory.dedupedToast'));
      setAdding(false);
      setNewContent('');
      setNewKey('');
      await refresh(qInput);
    } catch { /* 校验错误（空内容/非法枚举）已 toast */ } finally {
      setBusy(false);
    }
  };

  const submitEdit = async (id: string) => {
    const content = editContent.trim();
    if (!content || busy) return;
    setBusy(true);
    try {
      await memoryApi.update(id, { content, kind: editKind });
      setEditingId(null);
      await refresh(qInput);
    } catch { /* toast 已由 client 弹出 */ } finally {
      setBusy(false);
    }
  };

  const togglePin = async (m: MemoryRecord) => {
    try {
      await memoryApi.update(m.id, { pinned: !m.pinned });
      await refresh(qInput);
    } catch { /* toast 已由 client 弹出 */ }
  };

  const doDelete = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await memoryApi.remove(id);
      setConfirmDel(null);
      await refresh(qInput);
    } catch { /* toast 已由 client 弹出 */ } finally {
      setBusy(false);
    }
  };

  const doClear = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await memoryApi.clear(clearScope === 'all' ? undefined : { scope: clearScope });
      toast.success(t('settings.memory.clearedToast', { count: r.removed }));
      setClearOpen(false);
      await refresh(qInput);
    } catch { /* toast 已由 client 弹出 */ } finally {
      setBusy(false);
    }
  };

  const sourceLabel = (s: string) => {
    const key = `settings.memory.sources.${s}`;
    const label = t(key);
    return label === key ? s : label;
  };

  const kindSelect = (value: Kind, onChange: (k: Kind) => void) => (
    <select
      value={value}
      onChange={(e) => onChange(asKind(e.target.value))}
      className="h-8 rounded-md border border-input bg-background px-2 text-xs"
    >
      {KINDS.map((k) => (
        <option key={k} value={k}>{t(`settings.memory.kinds.${k}`)}</option>
      ))}
    </select>
  );

  const renderCard = (m: MemoryRecord) => {
    const editing = editingId === m.id;
    return (
      <div key={m.id} className="rounded-lg border bg-background p-3 transition-colors hover:bg-muted/40">
        {editing ? (
          <div className="flex flex-col gap-2">
            <Input value={editContent} onChange={(e) => setEditContent(e.target.value)} className="text-sm" />
            <div className="flex items-center gap-2">
              {kindSelect(editKind, setEditKind)}
              <span className="flex-1" />
              <Button size="sm" variant="outline" onClick={() => setEditingId(null)} disabled={busy}>
                {t('settings.memory.cancel')}
              </Button>
              <Button size="sm" onClick={() => void submitEdit(m.id)} disabled={busy || !editContent.trim()}>
                {t('settings.memory.save')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 break-words text-sm leading-relaxed">{m.content}</p>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button" size="icon" variant="ghost" className="size-7"
                  aria-label={m.pinned ? t('settings.memory.unpin') : t('settings.memory.pin')}
                  onClick={() => void togglePin(m)}
                >
                  {m.pinned ? <PinOff className="size-3.5 text-primary" /> : <Pin className="size-3.5" />}
                </Button>
                <Button
                  type="button" size="icon" variant="ghost" className="size-7"
                  aria-label={t('settings.memory.edit')}
                  onClick={() => { setEditingId(m.id); setEditContent(m.content); setEditKind(asKind(m.kind)); }}
                >
                  <Pencil className="size-3.5" />
                </Button>
                {confirmDel === m.id ? (
                  <Button type="button" size="sm" variant="destructive" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void doDelete(m.id)}>
                    {t('settings.memory.confirmDelete')}
                  </Button>
                ) : (
                  <Button
                    type="button" size="icon" variant="ghost"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    aria-label={t('settings.memory.delete')}
                    onClick={() => setConfirmDel(m.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                )}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className={KIND_CLASS[asKind(m.kind)]}>
                {t(`settings.memory.kinds.${m.kind}`)}
              </Badge>
              {m.scope === 'project' && m.project_key && (
                <Badge variant="outline" className="max-w-48 truncate font-mono text-[10px] text-muted-foreground" title={m.project_key}>
                  {shortPath(m.project_key)}
                </Badge>
              )}
              <Badge variant="outline" className="text-[10px] text-muted-foreground">
                {sourceLabel(m.source)}
              </Badge>
              {m.pinned && <Pin className="size-3 text-primary" />}
              <span className="ms-auto text-[10px] text-muted-foreground">{fmtDate(m.updated_at)}</span>
            </div>
            {m.origin && <MemoryOrigin key={m.origin.message_id} id={m.id} />}
          </>
        )}
      </div>
    );
  };

  const empty = (items ?? []).length === 0;

  return (
    <div className="flex flex-col gap-4">
      {/* 两个行为开关 */}
      <div className="border-t border-border">
        {(['inject_enabled', 'auto_save_enabled'] as const).map((key) => (
          <Row key={key}
            title={t(key === 'inject_enabled' ? 'settings.memory.inject' : 'settings.memory.distill')}
            description={t(key === 'inject_enabled' ? 'settings.memory.injectDesc' : 'settings.memory.distillDesc')}>
            <Switch size="sm" aria-label={t(key === 'inject_enabled' ? 'settings.memory.inject' : 'settings.memory.distill')} checked={!!cfg?.[key] && cfg.inject_enabled} disabled={!cfg || (key === 'auto_save_enabled' && !cfg.inject_enabled)} onCheckedChange={(v) => void toggleConfig(key, v)} />
          </Row>
        ))}
      </div>

      {/* 搜索：一条记忆都没有时没有可搜的 */}
      {(!empty || !!qInput || !!appliedQuery) && (
        <div className="relative">
          <Search className="absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder={t('settings.memory.searchPh')}
            aria-label={t('settings.memory.searchPh')}
            className="ps-8 pe-8 text-sm"
          />
          {loading && <Loader2 className="absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />}
        </div>
      )}

      {/* 新增：按钮 ⇄ 表单 */}
      {adding ? (
        <div className="rounded-lg border border-dashed bg-muted/30 p-3">
          <div className="flex flex-col gap-2">
            <Input
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder={t('settings.memory.contentPh')}
              className="text-sm"
              autoFocus
            />
            <div className="flex flex-wrap items-center gap-2">
              {kindSelect(newKind, setNewKind)}
              <select
                value={newScope}
                onChange={(e) => setNewScope(e.target.value === 'project' ? 'project' : 'global')}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="global">{t('settings.memory.scopeGlobal')}</option>
                <option value="project">{t('settings.memory.scopeProject')}</option>
              </select>
              {newScope === 'project' && (
                <Input
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                  placeholder={t('settings.memory.projectKeyPh')}
                  className="h-8 min-w-48 flex-1 text-xs"
                />
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setAdding(false)} disabled={busy}>
                {t('settings.memory.cancel')}
              </Button>
              <Button size="sm" onClick={() => void submitAdd()} disabled={busy || !newContent.trim() || (newScope === 'project' && !newKey.trim())}>
                {t('settings.memory.save')}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />
            {t('settings.memory.add')}
          </Button>
          {!empty && !appliedQuery && (
            <Button
              size="sm" variant="ghost" className="text-muted-foreground hover:text-destructive"
              data-testid="memory-clear"
              onClick={() => { setClearScope('all'); setClearOpen(true); }}
            >
              <Trash2 className="size-3.5" />
              {t('settings.memory.clear')}
            </Button>
          )}
        </div>
      )}

      {/* 列表：项目分组 + 全局分组 */}
      {items === null ? (
        <div className="flex items-center justify-center py-10 text-muted-foreground">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <span className="text-sm">—</span>}
        </div>
      ) : empty ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
          {appliedQuery ? t('settings.memory.emptySearch') : t('settings.memory.empty')}
        </div>
      ) : appliedQuery ? (
        <div className="space-y-2">{items.map(renderCard)}</div>
      ) : (
        <div className="flex flex-col gap-4">
          {grouped.project.length > 0 && (
            <section>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                {t('settings.memory.projectGroup')} ({grouped.project.length})
              </h4>
              <div className="space-y-2">{grouped.project.map(renderCard)}</div>
            </section>
          )}
          {grouped.global.length > 0 && (
            <section>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                {t('settings.memory.globalGroup')} ({grouped.global.length})
              </h4>
              <div className="space-y-2">{grouped.global.map(renderCard)}</div>
            </section>
          )}
        </div>
      )}

      <Dialog open={clearOpen} onOpenChange={(open) => { if (!busy) setClearOpen(open); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.memory.clearTitle')}</DialogTitle>
            <DialogDescription>{t('settings.memory.clearBody')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2" role="radiogroup" aria-label={t('settings.memory.clearTitle')}>
            {(['all', 'global', 'project'] as const).map((scope) => {
              const count = scope === 'all' ? (items ?? []).length : grouped[scope].length;
              return (
                <label key={scope} className="flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-sm has-[:checked]:border-primary">
                  <input
                    type="radio" name="memory-clear-scope" value={scope}
                    checked={clearScope === scope} disabled={!count}
                    onChange={() => setClearScope(scope)}
                  />
                  <span className="flex-1">{t(`settings.memory.clearScopes.${scope}`)}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                </label>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClearOpen(false)} disabled={busy}>{t('settings.memory.cancel')}</Button>
            <Button variant="destructive" onClick={() => void doClear()} disabled={busy} data-testid="memory-clear-confirm">
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {t('settings.memory.clearConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
