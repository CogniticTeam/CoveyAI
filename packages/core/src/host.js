// What the program that runs core can offer. Desktop and the command line offer everything; the web chat runs the same
// core in a browser tab, which has no shell, no Git and no screen to control. It says so here once, before the first run,
// and the agent then neither offers those tools nor claims them.
const everything = { withoutTools: new Set(), guide: '', beforeTool: null, afterTool: null, workspaceFor: null, online: null };
let host = everything;

/**
 * @param {{ withoutTools?: Iterable<string>, guide?: string,
 *   beforeTool?: (name: string, args: object, context: object) => Promise<void>,
 *   afterTool?: (name: string, args: object, context: object) => Promise<string | void>,
 *   workspaceFor?: (sessionId: string) => string, online?: () => boolean }} limits
 *   guide: said to the model after its instructions. beforeTool / afterTool: run around every tool call, for a host whose
 *   files live somewhere else; a text returned by afterTool is the reason the result could not be kept. workspaceFor: the folder a conversation
 *   without a chosen one works in; without it, file tools stay off until a folder is chosen.
 *   online: whether there is a network at all; scheduled tasks wait for one.
 */
export function setHost(limits) { host = { ...everything, ...limits, withoutTools: new Set(limits?.withoutTools ?? []) }; }
export const hostOffers = name => !host.withoutTools.has(name);
export const hostGuide = () => host.guide;
export const beforeHostTool = (...call) => host.beforeTool?.(...call);
export const afterHostTool = (...call) => host.afterTool?.(...call);
export const hostWorkspace = sessionId => host.workspaceFor?.(sessionId) ?? null;
export const hostOnline = () => (host.online ? host.online() : globalThis.navigator?.onLine) !== false;
