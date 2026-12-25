import { createContext } from 'react';

/**
 * Conversation the replies belong to when it is not in the route, as in the
 * web client, whose conversations live in the browser rather than at a URL.
 * An empty `conversationId` (a web guest) hides reply feedback.
 */
export const ReplyFeedbackScope = createContext<{ conversationId: string; model: string } | null>(null);
