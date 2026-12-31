import type { ToolCallBlock } from '@agentscope-ai/agentscope/message';
import { ShieldCheck } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';

import { ChoiceCard } from './ChoiceCard';
import { SecretArea } from './SecretReveal';
import { getDisplayName, renderConfirmBody } from './tool-renderers';
import { ToolLiveContext } from './tool-renderers/live';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle, useMaskedCalls } from '@/lib/secretScope';
import { getToolDisplayName } from '@/lib/toolDisplayName';

/** 参数里的密钥默认遮盖；要看清楚再批准时点「显示密钥」。只影响显示，批准的仍是原始调用。 */
function ConfirmBody({ toolCall }: { toolCall: ToolCallBlock }) {
	const { t } = useTranslation();
	const [shown] = useMaskedCalls([{ call: toolCall }]);
	return <>{renderConfirmBody(shown.call, t)}</>;
}

/** Why Covey asks although the mode would allow it (core/src/content-guard.js). */
interface Caution { code: 'planted' | 'secretOut' | 'secretTyped' | 'skill' | 'privateOut' | 'networkLocal' | 'networkWide' | 'networkInternet' | 'networkPrivate' | 'taskApp'; source: string }
const CAUTIONS = new Set(['planted', 'secretOut', 'secretTyped', 'skill', 'privateOut', 'networkLocal', 'networkWide', 'networkInternet', 'networkPrivate', 'taskApp']);

type SelectOption = 'yes' | 'yes_with_rule' | 'yes_in_folder' | 'no';

/**
 * 权限确认卡：与问题卡同一外观（编号选项 + 「或告诉 Covey 该怎么做」输入行）。
 *
 * - 1 允许 / 2 本次对话内都允许 / 3 在这个文件夹里始终允许（有建议规则时）/ 最后一项 拒绝；数字键、点击直接作答。
 *   范围写在选项上，也随规则交给本地服务，说到哪就管到哪。
 * - 写了回复再发送 = 拒绝，并把这段话交给 AI（它据此换做法）。回复永远不会变成授权。
 * - 关闭 / Esc = 拒绝。
 * - 没有任何动画：出现、消失、悬停、作答都不过渡。
 */
export function ConfirmCard({
	toolCall,
	onUserConfirm,
	keyboard = true,
}: {
	toolCall: ToolCallBlock;
	onUserConfirm: (
		confirm: boolean,
		rules?: ToolCallBlock['suggested_rules'],
		feedback?: string,
	) => Promise<void>;
	/** 同屏有多张确认卡时只让第一张响应键盘。 */
	keyboard?: boolean;
}) {
	const { t } = useTranslation();
	const caution = (toolCall as { caution?: Caution }).caution;
	const hasSuggestedRules = !!toolCall.suggested_rules?.length;
	// Computer use asks per app, like ChatGPT: Allow / Always allow “App” / Cancel.
	const appRule = toolCall.suggested_rules?.[0];
	const computerApp =
		toolCall.name === 'Computer' && appRule?.rule_content?.startsWith('app:')
			? appRule.rule_content.slice(4)
			: '';
	// The network is opened for one command, or for this conversation at most (core/src/harness/permission-policy.js).
	const networkRule = toolCall.name === 'Bash' && appRule?.rule_content?.startsWith('net:') ? appRule.rule_content : '';
	// 有「记住」选项时第一项写明「仅允许一次」，免得和第二项分不清。
	const yesLabel = hasSuggestedRules && !computerApp ? t('confirmCard.allowOnce') : t('confirmCard.allow');
	const noLabel = computerApp ? t('confirmCard.cancel') : t('confirmCard.deny');
	const keys: SelectOption[] = !hasSuggestedRules ? ['yes', 'no'] : computerApp || networkRule ? ['yes', 'yes_with_rule', 'no'] : ['yes', 'yes_with_rule', 'yes_in_folder', 'no'];

	const [picked, setPicked] = useState<SelectOption | null>(null);
	const [reply, setReply] = useState('');
	const [busy, setBusy] = useState(false);
	const submittingRef = useRef(false);

	const answer = useCallback(
		async (choice: SelectOption, feedback?: string) => {
			if (submittingRef.current) return;
			submittingRef.current = true;
			setPicked(choice);
			setBusy(true);
			try {
				if (choice === 'yes_with_rule' || choice === 'yes_in_folder') {
					const scope = computerApp ? 'always' : choice === 'yes_in_folder' ? 'project' : 'session';
					await onUserConfirm(true, [{ ...toolCall.suggested_rules![0], scope } as NonNullable<ToolCallBlock['suggested_rules']>[number]]);
				}
				else if (choice === 'yes') await onUserConfirm(true);
				else await onUserConfirm(false, undefined, feedback);
			} catch {
				submittingRef.current = false;
				setBusy(false);
				setPicked(null);
			}
		},
		[onUserConfirm, toolCall.suggested_rules, computerApp],
	);

	const ruleLabel = hasSuggestedRules
		? computerApp
			? t('confirmCard.alwaysAllowApp', { app: computerApp })
			: networkRule ? t(networkRule === 'net:local' ? 'confirmCard.localNetworkInChat' : 'confirmCard.commandOnlineInChat')
			: t('confirmCard.yesWithRule', {
					toolName: getToolDisplayName(toolCall.suggested_rules![0].tool_name, t),
					// 匹配"任意调用"的规则 rule_content 为空 —— 直接插值
					// 会渲染成一句以空串结尾的残句，回填成人话。
					ruleContent: maskTitle(toolCall.suggested_rules![0].rule_content ?? '') || t('panel.permission.anyInvocation'),
				})
		: '';
	const labels: Record<SelectOption, string> = { yes: yesLabel, yes_with_rule: ruleLabel, yes_in_folder: t('confirmCard.alwaysInFolder'), no: noLabel };
	const trimmed = reply.trim();

	return (
		<ChoiceCard
			dataAttr={{ 'data-confirm-card': '' }}
			still
			keyboard={keyboard}
			icon={<ShieldCheck />}
			title={t('confirmCard.title')}
			question={caution && CAUTIONS.has(caution.code) ? <span data-confirm-caution={caution.code} className="[overflow-wrap:anywhere]">{t(`confirmCard.caution.${caution.code}`, { source: maskTitle(String(caution.source ?? '')) })}</span> : t('chat.confirmToolCall')}
			options={keys.map((k) => ({ label: <span className="[overflow-wrap:anywhere]">{labels[k]}</span> }))}
			chosen={picked ? [keys.indexOf(picked)] : []}
			onPick={(i) => void answer(keys[i])}
			reply={reply}
			onReplyChange={setReply}
			replyPlaceholder={t('confirmCard.replyPlaceholder')}
			replyMaxLength={1000}
			canSend={!!trimmed}
			onSend={() => void answer('no', trimmed)}
			onClose={() => void answer('no')}
			closeLabel={noLabel}
			// 写了回复时按钮写明后果：拒绝这次操作，并把这段话交给 AI。
			sendLabel={trimmed ? t('confirmCard.denyAndReply') : undefined}
			busy={busy}
		>
			{/* 卡片不做任何动画：工具名和参数直接完整显示，不走流动效果。 */}
			<ToolLiveContext.Provider value={false}>
				<SecretArea className="flex max-w-full flex-col gap-1.5">
					<div className="text-[13px] font-medium text-secondary-foreground">{getDisplayName(toolCall, t)}</div>
					{/* Capped so a long tool input (raw JSON for MCP tools) cannot
					    grow the card past the viewport — it floats above the
					    composer and is out of flow, so nothing else clips it. */}
					<div className="max-h-[200px] max-w-full overflow-y-auto rounded-lg bg-muted px-3 py-2 dark:bg-background">
						<ConfirmBody toolCall={toolCall} />
					</div>
				</SecretArea>
			</ToolLiveContext.Provider>
		</ChoiceCard>
	);
}
