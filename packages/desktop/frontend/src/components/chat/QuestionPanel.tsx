import { ChevronLeft, ChevronRight, CircleHelp } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';

import { ChoiceCard } from './ChoiceCard';
import { Button } from '@/components/ui/button';
import type { UserQuestionEntry } from '@/hooks/useMessages';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';

type Answer = { selected: string[]; other?: string };

/**
 * AskUserQuestion 问题卡：AI 在运行中途抛出的选择题，浮在输入框上方。
 *
 * 一张卡完成作答：编号选项 + 「或自行撰写回复」。单选点击 / 按数字键即作答，
 * 多选点击切换、Enter 发送；写了回复直接 Enter 发送。不再有单独的补充信息页。
 * 一次问多道题时逐题显示（标题行有 1/N 翻页），最后一题作答后一起提交。
 * 跳过 = 这题不答；关闭 / Esc = 整轮取消。
 */
export function QuestionPanel({
	entry,
	onSubmit,
	onCancel,
}: {
	entry: UserQuestionEntry;
	onSubmit: (answers: Answer[], note: string) => Promise<void> | void;
	onCancel: () => Promise<void> | void;
}) {
	const { t } = useTranslation();
	const questions = useMemo(() => entry.questions ?? [], [entry.questions]);
	const total = questions.length;

	const [page, setPage] = useState(0);
	const [selections, setSelections] = useState<string[][]>(() => questions.map(() => []));
	const [others, setOthers] = useState<string[]>(() => questions.map(() => ''));
	const [busy, setBusy] = useState(false);
	const submittingRef = useRef(false);

	const q = questions[page];
	const isLast = page >= total - 1;

	const finish = useCallback(
		async (cancelled: boolean, nextSelections = selections, nextOthers = others) => {
			if (submittingRef.current) return;
			submittingRef.current = true;
			setBusy(true);
			const answers = questions.map((_, i) => {
				const other = (nextOthers[i] ?? '').trim();
				return { selected: nextSelections[i] ?? [], other: other || undefined };
			});
			try {
				if (cancelled) await onCancel();
				else await onSubmit(answers, '');
			} catch {
				submittingRef.current = false;
				setBusy(false);
			}
		},
		[questions, selections, others, onSubmit, onCancel],
	);

	const advance = useCallback(
		(nextSelections = selections, nextOthers = others) => {
			if (isLast) void finish(false, nextSelections, nextOthers);
			else setPage((p) => p + 1);
		},
		[isLast, finish, selections, others],
	);

	const pick = useCallback(
		(index: number) => {
			const label = q?.options?.[index]?.label;
			if (!label) return;
			const cur = selections[page] ?? [];
			if (q?.multiSelect) {
				const next = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label];
				setSelections((prev) => prev.map((v, i) => (i === page ? next : v)));
				return;
			}
			// 单选：选中即作答（有下一题就翻到下一题，最后一题直接提交）。
			const nextSelections = selections.map((v, i) => (i === page ? [label] : v));
			setSelections(nextSelections);
			advance(nextSelections);
		},
		[q, selections, page, advance],
	);

	if (!q) return null;

	const reply = others[page] ?? '';
	const chosen = (selections[page] ?? [])
		.map((label) => q.options?.findIndex((o) => o.label === label) ?? -1)
		.filter((i) => i >= 0);
	const canSend = chosen.length > 0 || !!reply.trim();

	const pager =
		total > 1 ? (
			<div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					disabled={page === 0 || busy}
					onClick={() => setPage((p) => Math.max(0, p - 1))}
					aria-label={t('questionPanel.prev')}
				>
					<ChevronLeft />
				</Button>
				<span className="min-w-8 text-center text-xs tabular-nums">
					{page + 1}/{total}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					disabled={isLast || busy}
					onClick={() => setPage((p) => Math.min(total - 1, p + 1))}
					aria-label={t('questionPanel.next')}
				>
					<ChevronRight />
				</Button>
			</div>
		) : null;

	return (
		<ChoiceCard
			// 换题时重置键盘高亮
			key={page}
			dataAttr={{ 'data-question-card': '' }}
			icon={<CircleHelp />}
			title={t('questionCard.title')}
			headerExtra={pager}
			// 只遮盖显示；提交的仍是选项原文。
			question={maskTitle(q.question)}
			options={(q.options ?? []).map((o) => ({ label: maskTitle(o.label), description: o.description ? maskTitle(o.description) : undefined }))}
			chosen={chosen}
			onPick={pick}
			reply={reply}
			onReplyChange={(text) => setOthers((prev) => prev.map((v, i) => (i === page ? text : v)))}
			replyPlaceholder={t('questionCard.replyPlaceholder')}
			replyMaxLength={500}
			canSend={canSend}
			onSend={() => advance()}
			onSkip={() => {
				// 跳过这题：清掉这题已填的内容再前进，免得「跳过」却交上去半截答案。
				const nextSelections = selections.map((v, i) => (i === page ? [] : v));
				const nextOthers = others.map((v, i) => (i === page ? '' : v));
				setSelections(nextSelections);
				setOthers(nextOthers);
				advance(nextSelections, nextOthers);
			}}
			onClose={() => void finish(true)}
			closeLabel={t('questionCard.close')}
			busy={busy}
		/>
	);
}
