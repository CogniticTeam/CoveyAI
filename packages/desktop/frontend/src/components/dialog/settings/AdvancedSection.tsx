// Settings → Advanced: hooks, traces and language servers.
import { Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { apiUrl, Row } from './shared';
import { extractError } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import { plainError } from '@/lib/plainError';


// ==================== 高级板块（钩子 / 轨迹 / 语言服务） ====================

/** `/admin/runtime` 里与"高级"相关的字段。 */
interface LspServerConfig {
	command: string;
	args?: string[];
	initializationOptions?: Record<string, unknown>;
}

interface McpServerConfig {
	command?: string;
	url?: string;
	args?: string[];
	env?: Record<string, string>;
	enabled?: boolean;
}

interface McpServerStatus {
	name: string;
	command: string;
	args: string[];
	status: 'ok' | 'error' | 'disabled';
	tools?: string[];
	error?: string;
	stderrTail?: string | null;
}

interface AdvancedRuntime {
	hooksEnabled?: boolean;
	traceEnabled?: boolean;
	traceFullBody?: boolean;
	changesAware?: boolean;
	lspServers?: Record<string, LspServerConfig>;
	mcpServers?: Record<string, McpServerConfig>;
}

interface LspEntry {
	ext: string;
	command: string;
	args: string[];
	label: string;
	path: string;
	/**
	 * Server-specific init params. For typescript-language-server this carries
	 * `tsserver.path` — without it the server looks for typescript inside the
	 * opened project and exits when it isn't there (which is the common case).
	 * The backend probes for a usable tsserver and fills this in.
	 */
	initializationOptions?: Record<string, unknown>;
}

interface LspProbe {
	installed: LspEntry[];
	configured: Record<string, LspServerConfig>;
}

/**
 * 高级板块：钩子开关、轨迹开关、语言服务、项目钩子信任。
 *
 * 自包含（自己 fetch / 自己 save），不并入上面那套 `runtime` state ——
 * 那套只认三个数字字段，硬塞进来会让它的类型和保存路径都变形。
 * 代价是打开设置页时多几次 GET，可接受。
 *
 * @returns 高级板块的行列表（无标题，标题由调用方渲染）。
 */
export function AdvancedSection({ showMcp = true }: { showMcp?: boolean }) {
	const { t } = useTranslation();
	const [rt, setRt] = useState<AdvancedRuntime | null>(null);
	const [lsp, setLsp] = useState<LspProbe | null>(null);
	// 最近工作目录 —— 项目钩子信任需要一个具体目录，
	// 而设置页不属于任何会话，只能用"最近用过的那个"。
	const [recentCwd, setRecentCwd] = useState<string | null>(null);
	const [trusted, setTrusted] = useState<boolean | null>(null);
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	// 探测失败 ≠ 没有。连不上后端时如果显示"未检测到已安装的 language server"，
	// 用户会去装 server，而真正该做的是检查连接 —— 两句话必须分开。
	const [loadErr, setLoadErr] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			const failed: string[] = [];
			const get = async (p: string) => {
				try {
					const r = await fetch(apiUrl(p));
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					return await r.json();
				} catch (e) {
					failed.push(`${p} (${e instanceof Error ? e.message : String(e)})`);
					return null;
				}
			};
			const [a, b, d] = await Promise.all([
				get('/admin/runtime'),
				get('/admin/lsp'),
				// 后端决定"现在该用哪个目录"（最近工作目录 → 最近有目录的会话），
				// 并负责归一化 —— 前端拼接很容易在 /var 与 /private/var 上翻车。
				get('/admin/current-workspace'),
			]);
			if (cancelled) return;
			setRt(a);
			setLsp(b);
			const cwd: string | null = (d as { cwd?: string | null } | null)?.cwd ?? null;
			setRecentCwd(cwd);
			// 钩子状态需要一个具体目录：拿到 cwd 之后再问，没有 cwd 时干脆不问。
			if (cwd) {
				const hk = await get(`/hooks?cwd=${encodeURIComponent(cwd)}`);
				if (cancelled) return;
				setTrusted(Boolean(hk?.projectHooksTrusted));
			}
			if (!cancelled && failed.length) setLoadErr(failed.join('; '));
		})();
		return () => { cancelled = true; };
	}, []);

	async function save(patch: Partial<AdvancedRuntime>) {
		setBusy(true);
		setErr(null);
		try {
			const r = await fetch(apiUrl('/admin/runtime'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch),
			});
			if (!r.ok) throw new Error(plainError((await extractError(r)).detail));
			setRt(await r.json());
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function setTrust(next: boolean) {
		if (!recentCwd) return;
		setBusy(true);
		setErr(null);
		try {
			const r = await fetch(apiUrl('/hooks/trust'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ cwd: recentCwd, trust: next }),
			});
			if (!r.ok) throw new Error(plainError((await extractError(r)).detail));
			const body = await r.json();
			setTrusted(Boolean(body.trusted));
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	// ---- MCP 服务器 ----
	const [mcpProbe, setMcpProbe] = useState<McpServerStatus[] | null>(null);
	const [mcpProbing, setMcpProbing] = useState(false);
	const [mcpName, setMcpName] = useState('');
	const [mcpCommand, setMcpCommand] = useState('');
	const [mcpArgs, setMcpArgs] = useState('');

	const probeMcp = useCallback(async () => {
		setMcpProbing(true);
		try {
			const r = await fetch(apiUrl('/mcp/servers'));
			if (!r.ok) throw new Error(plainError((await extractError(r)).detail));
			const body = await r.json();
			setMcpProbe(body.servers ?? []);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setMcpProbing(false);
		}
	}, []);

	const saveMcp = async (next: Record<string, McpServerConfig>) => {
		await save({ mcpServers: next });
		void probeMcp();
	};

	const addMcp = async () => {
		const name = mcpName.trim();
		const command = mcpCommand.trim();
		if (!name || !command) return;
		const args = mcpArgs.trim().split(/\s+/).filter(Boolean);
		const next = { ...(rt?.mcpServers ?? {}), [name]: { command, args } };
		setMcpName('');
		setMcpCommand('');
		setMcpArgs('');
		await saveMcp(next);
	};

	const removeMcp = async (name: string) => {
		const next = { ...(rt?.mcpServers ?? {}) };
		delete next[name];
		await saveMcp(next);
	};

	/** 把探测到的 server 写进 lspServers；写绝对路径（它可能不在 PATH 上）。 */
	function enableLsp(entry: LspEntry) {
		const server: LspServerConfig = { command: entry.path, args: entry.args ?? [] };
		if (entry.initializationOptions) server.initializationOptions = entry.initializationOptions;
		const next: Record<string, LspServerConfig> = { ...(rt?.lspServers ?? {}), [entry.ext]: server };
		return save({ lspServers: next });
	}

	function disableLsp(ext: string) {
		const next = { ...(rt?.lspServers ?? {}) };
		delete next[ext];
		return save({ lspServers: next });
	}

	const configuredExts = Object.keys(rt?.lspServers ?? {});
	const installed = lsp?.installed ?? [];

	return (
		<>
			{loadErr && (
				<div className="rounded-md border border-destructive bg-destructive-soft px-3 py-2 text-xs text-destructive">
					{t('settings.loadFailed', { error: loadErr })}
				</div>
			)}
			{err && (
				<div className="rounded-md border border-destructive bg-destructive-soft px-3 py-2 text-xs text-destructive">
					{err}
				</div>
			)}

			<Row title={t('settings.advanced.hooks.title')} description={t('settings.advanced.hooks.desc')}>
				<Switch
					size="sm"
					aria-label={t('settings.advanced.hooks.title')}
					checked={rt?.hooksEnabled !== false}
					disabled={busy || rt === null}
					onCheckedChange={(v) => void save({ hooksEnabled: v })}
				/>
			</Row>

			<Row title={t('settings.advanced.trace.title')} description={t('settings.advanced.trace.desc')}>
				<Switch
					size="sm"
					aria-label={t('settings.advanced.trace.title')}
					checked={rt?.traceEnabled !== false}
					disabled={busy || rt === null}
					onCheckedChange={(v) => void save({ traceEnabled: v })}
				/>
			</Row>

			{/* Depends on traces: hidden while traces are off; the saved value is kept. */}
			{rt?.traceEnabled !== false && (
				<Row title={t('settings.advanced.traceFull.title')} description={t('settings.advanced.traceFull.desc')}>
					<Switch
						size="sm"
						aria-label={t('settings.advanced.traceFull.title')}
						checked={rt?.traceFullBody === true}
						disabled={busy || rt === null}
						onCheckedChange={(v) => void save({ traceFullBody: v })}
					/>
				</Row>
			)}

			{/* On for everyone; the row stays only for people who turned it off earlier, so they can turn it back on. */}
			{rt?.changesAware === false && (
				<Row title={t('settings.advanced.changes.title')} description={t('settings.advanced.changes.desc')}>
					<Switch size="sm" aria-label={t('settings.advanced.changes.title')} checked={false} disabled={busy} onCheckedChange={(v) => void save({ changesAware: v })} />
				</Row>
			)}

			{/* ---- 语言服务：本机没有可用的 server 时没什么可设置，不显示 ---- */}
			{(installed.length > 0 || configuredExts.length > 0) && <>
				<Row title={t('settings.advanced.lsp.title')} description={t('settings.advanced.lsp.desc')} />
				{installed.map(entry => {
					const on = configuredExts.includes(entry.ext);
					return (
						<Row key={`${entry.ext}-${entry.command}`} title={<>{entry.label} <span className="text-muted-foreground">{entry.ext}</span></>}
							description={<span className="block truncate font-code text-[11px]">{entry.path}</span>}>
							<Button type="button" variant={on ? 'ghost' : 'outline'} size="sm" disabled={busy || rt === null}
								onClick={() => (on ? void disableLsp(entry.ext) : void enableLsp(entry))}>
								{on ? t('settings.advanced.lsp.disable') : t('settings.advanced.lsp.enable')}
							</Button>
						</Row>
					);
				})}
				{configuredExts.filter(ext => !installed.some(entry => entry.ext === ext)).map(ext => (
					<Row key={ext} title={ext} description={<span className="block truncate font-code text-[11px]">{rt?.lspServers?.[ext]?.command}</span>}>
						<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void disableLsp(ext)}>{t('settings.advanced.lsp.disable')}</Button>
					</Row>
				))}
			</>}

			{/* ---- 项目钩子信任 ---- */}
			<Row title={t('settings.advanced.trust.title')} description={t('settings.advanced.trust.desc')}>
				{recentCwd === null ? (
					<span className="text-xs text-muted-foreground">{t('settings.advanced.trust.none')}</span>
				) : (
					<div className="flex items-center gap-3">
						<span className="max-w-[16rem] truncate font-code text-[11px] text-muted-foreground">
							{recentCwd}
						</span>
						<Button
							type="button"
							variant={trusted ? 'ghost' : 'outline'}
							size="sm"
							disabled={busy}
							onClick={() => void setTrust(!trusted)}
						>
							{trusted ? t('settings.advanced.trust.revoke') : t('settings.advanced.trust.trust')}
						</Button>
					</div>
				)}
			</Row>

			{/* ---- MCP 服务器（集成页已有完整的 MCP 管理时不再重复） ---- */}
			{showMcp && <>
			<Row title={t('settings.advanced.mcp.title')} description={t('settings.advanced.mcp.desc')}>
				<div className="flex items-center gap-2">
					<Button type="button" variant="outline" size="sm" disabled={mcpProbing} onClick={() => void probeMcp()}>
						{mcpProbing ? t('settings.advanced.mcp.probing') : t('settings.advanced.mcp.probe')}
					</Button>
				</div>
			</Row>
			{(rt?.mcpServers && Object.keys(rt.mcpServers).length > 0) || (mcpProbe && mcpProbe.length > 0) ? (
				<ul className="flex flex-col gap-y-1.5">
					{Object.entries(rt?.mcpServers ?? {}).map(([name, def]) => {
						const st = mcpProbe?.find((p) => p.name === name);
						const endpoint = def.url ?? [def.command, ...(def.args ?? [])].filter(Boolean).join(' ');
						return (
							<li key={name} className="group flex items-center gap-x-2 rounded-md border px-2 py-1.5 text-xs">
								<span className="shrink-0 font-medium">{name}</span>
								<span className="min-w-0 flex-1 truncate font-code text-[11px] text-muted-foreground" title={endpoint}>
									{endpoint}
								</span>
								{def.enabled === false || st?.status === 'disabled' ? (
									<Badge variant="secondary" className="shrink-0">{t('desktopPlugins.disabled')}</Badge>
								) : st?.status === 'ok' ? (
									<Badge variant="secondary" className="shrink-0">
										{t('settings.advanced.mcp.toolsCount', { count: st.tools?.length ?? 0 })}
									</Badge>
								) : st?.status === 'error' ? (
									<span className="shrink-0 text-destructive" title={st.error}>
										<TriangleAlert className="size-3.5" />
									</span>
								) : null}
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={t('settings.advanced.mcp.delete')}
									className="ms-auto shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
									onClick={() => void removeMcp(name)}
								>
									<Trash2 />
								</Button>
							</li>
						);
					})}
				</ul>
			) : (
				<p className="px-1 text-xs text-muted-foreground">{t('settings.advanced.mcp.noServers')}</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Input
					value={mcpName}
					onChange={(e) => setMcpName(e.target.value)}
					placeholder={t('settings.advanced.mcp.namePlaceholder')}
					className="h-8 w-32 font-code text-xs"
					spellCheck={false}
				/>
				<Input
					value={mcpCommand}
					onChange={(e) => setMcpCommand(e.target.value)}
					placeholder={t('settings.advanced.mcp.commandPlaceholder')}
					className="h-8 w-52 font-code text-xs"
					spellCheck={false}
				/>
				<Input
					value={mcpArgs}
					onChange={(e) => setMcpArgs(e.target.value)}
					placeholder={t('settings.advanced.mcp.argsPlaceholder')}
					className="h-8 w-52 font-code text-xs"
					spellCheck={false}
				/>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={!mcpName.trim() || !mcpCommand.trim() || busy}
					onClick={() => void addMcp()}
				>
					{t('settings.advanced.mcp.add')}
				</Button>
			</div>
			</>}
		</>
	);
}
