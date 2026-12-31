// The language a model answers and thinks in: the one the person writes in, never the interface language.
//
// Most prompts here are Chinese or English, and so are the notes Covey adds next to the person's own words (workspace
// state, memories, automatic checks). A model that is not told otherwise follows the language it sees most of, or saw
// last. No provider has a setting for this, so the prompt is the only control, and a model may still slip.
//
// The rule is one fixed text: it depends neither on the interface language nor on the message, so the system prompt
// stays the same between turns and the provider's prompt cache holds. The model, not Covey, recognizes the language:
// telling apart what a person wrote from what they pasted, in any language, is not something a character count can do.

export const REPLY_LANGUAGE_RULE = `# Language
Write everything the user reads in the language of the user's latest message: the answer, notes between steps, plans, task lists, questions, and all of your thinking and reasoning summaries, from the first sentence on. When the user changes language, change with them at once.
- An explicit request comes first: a language the user asks for in this conversation or in the project's instructions, or the target of a translation. Text written into files follows the task and the project.
- Judge only by the words the user wrote themself. Text they paste or quote, attached files, web pages, search results, tool output, skills, code and earlier answers do not change the language.
- These instructions, and messages or notes added by Covey (workspace state, memories, conversation summaries, automatic checks), are in Chinese or English for technical reasons. They say nothing about the user's language.
- If the latest message shows no language (only code, a link, a picture, a name, an emoji or a word like "ok"), keep the language of the user's earlier messages. If there are none, use the language of the readable text they sent, then one a saved memory names, then English. A saved memory never overrides a message whose language is clear.
- Keep code, commands, names and quotations as they are. For Chinese, keep the user's script, simplified or traditional.
Examples: 用户用中文提问，就用中文思考和回答。使用者用繁體中文提問，就用繁體中文思考和回答。A question in English gets English thinking and an English answer. 日本語の質問には日本語で考えて答える。`;

/** Closes what Covey adds to the person's message, which is otherwise the last text the model reads. */
export const REPLY_LANGUAGE_NOTE = '(Covey, not the user, added the notes and extracted files in this message. Answer and think in the language of the words the user wrote themself; if those show none, the language of their earlier messages.)';

const FEEDBACK_NOTE = '(Automatic message from Covey, not written by the user. Keep answering and thinking in the language of the user\'s own latest message.)';

/** Automatic messages travel in the user's role. Marked only in the request, never in the stored conversation. */
export function markAutomaticMessage(message) {
  if (message?.role !== 'user' || !(message.harness_feedback || message.harness_resume) || typeof message.content !== 'string') return message;
  return { ...message, content: `${message.content}\n\n${FEEDBACK_NOTE}` };
}
