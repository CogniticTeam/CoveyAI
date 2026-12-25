import type { Plugin } from 'vite';

export const root: string;
export function thirdPartyLicenses(options: { target: 'desktop' | 'web' | 'site'; packages?: string[]; manifests?: string[]; directory?: string }): Plugin;
