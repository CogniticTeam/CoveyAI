import { createContext } from 'react';

/** 工具卡片所在的那组工具是否还在运行（由 ASMessageBubble 的 ToolCallGroup 提供）。 */
export const ToolLiveContext = createContext(false);

/**
 * 这条回复是否还在进行。回复结束后仍没有结果的调用（中途关闭、旧记录）按已中断显示，
 * 不再一直转圈。默认视为进行中，保持原有表现。
 */
export const ToolReplyRunningContext = createContext(true);
