export const MASK: string;
export type SecretRange = { start: number; end: number; kind: string };
export type MaskFn = (value: string, kind: string) => string;
export function findSecrets(text: string, options?: { clipped?: boolean; onOpen?: (index: number) => void }): SecretRange[];
export function maskValue(value: string, kind?: string, options?: { tail?: boolean }): string;
export function maskSecrets(text: string, options?: { clipped?: boolean; mask?: MaskFn }): string;
export function maskStreaming(text: string, options?: { mask?: MaskFn }): string;
export function maskDeep<T>(value: T, options?: { clipped?: boolean; mask?: MaskFn }): T;
