// The app and its assistant were called CoCode, Corey and Tora before Covey. Long-term memories written in those days
// can still say "the app is called Tora", and a model repeats what it is told to remember. Such a line is a dated fact
// about this app, not about the user, so it is left out of what the model is given. It stays in the user's list of
// memories, where they can read or delete it. A memory that merely mentions an old name (a repository, a folder, a
// project of the user's) is kept. `ios/Covey/Services/PersonalMemory.swift` has the same rule; the two share
// `packages/core/test/product-name.samples.json`.
const OLD = '(?:ToraAI|Tora|CoCode|Corey)(?![\\w/-]|\\.\\w)';
const SELF = '(?:应用程序|应用|應用程式|應用|软件|軟體|產品|产品|助手|助理|\\b(?:app|application|assistant|product)\\b)';
const CALLED = '(?:名字|名称|名稱|名为|名為|名|叫做|叫|称为|稱為|是|\\b(?:named?|called|is)\\b)';
const GAP = '[^。.;；\\n]';
const RULES = [
  new RegExp(`${SELF}${GAP}{0,12}${CALLED}${GAP}{0,8}${OLD}`, 'iu'),
  new RegExp(`(?<![\\w./~-])${OLD}["”」』]?\\s*(?:是|为|為|\\bis\\b)\\s*(?:当前|當前|本|这个|這個|该|\\b(?:the|this)\\b)?(?:的|\\s|\\b(?:name|of|the|this)\\b){0,8}${SELF}`, 'iu'),
];

/** Whether a memory states a former name as the name of this app or its assistant. */
export function namesAppByOldName(content) {
  const text = String(content ?? '').normalize('NFKC');
  return RULES.some(rule => rule.test(text));
}
