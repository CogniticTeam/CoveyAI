import { useContext } from 'react';

import { ToolLiveContext } from './live';
import { InkText } from '@/components/markdown/InkText';
import { SecretScopeContext } from '@/lib/secretScope';

/**
 * 工具卡片里的文字（工具参数、命令、输出）：所在工具组还在运行时，用与正文相同的
 * 流动动画放出来；历史记录和已结束的工具直接显示，不重播。
 *
 * @param streaming 这段文字还在增长（模型正在写参数，工具还没有结果）。
 */
export function ToolText({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
	const live = useContext(ToolLiveContext);
	const { revealed, settled } = useContext(SecretScopeContext);
	// 切换「显示密钥」后整段换新：不留上一份文字，也不重播动画。
	return <InkText key={settled ? String(revealed) : undefined} text={text} streaming={live && streaming} reveal={live && !settled} className={className} />;
}
