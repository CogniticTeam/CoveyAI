/**
 * Where this interface runs. The web chat is built from the same source and replaces this module
 * (website/tochat/src/adapters/runtime.ts), so a page can leave out what only a computer program can do.
 */
export type ComputerFeature =
	/** Built-in browser */ | 'browser'
	/** Shell panel */ | 'terminal'
	/** Hooks, language servers and other programs core starts */ | 'programs'
	/** ChatGPT plan through Codex */ | 'codex'
	/** Models served on this computer */ | 'localModels'
	/** Reading other apps' conversations from their folders */ | 'sessionImport'
	/** App versions and updates */ | 'updates'
	/** Notices and file access of an installed app */ | 'thisComputer';

export const IN_BROWSER: boolean = false;
export const offers: (feature: ComputerFeature) => boolean = () => true;
/** The model services a person can add here, as the form should treat them. */
export const offersProvider = <T extends { key: string; modelList?: boolean }>(provider: T): T[] => [provider];
/** The web chat keeps its page in the part after `#`: its server knows one address only, so a reload always finds it. */
export const HASH_ROUTES: boolean = false;
/** The address of the page shown, for code outside the router. */
export const currentRoute = (): { pathname: string; search: string } => window.location;
/** Saves a file core made to the person's downloads. Only a browser needs it; the desktop opens the file itself. */
export const downloadCoreFile: ((path: string, sessionId?: string) => Promise<boolean>) | null = null;
/** Whether a folder of the computer can be chosen as the workspace. */
export const canChooseFolder: boolean = true;
/** A browser asks again before it opens a folder from an earlier visit; null when the person refused. */
export const reopenFolder: (path: string) => Promise<string | null> = async path => path;
