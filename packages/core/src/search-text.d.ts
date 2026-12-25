export function normalizeSearchText(text: string | null | undefined): string;
export function searchTerms(query: string | null | undefined): string[];
export function matchesAllTerms(normalizedText: string, terms: readonly string[]): boolean;
export function normalizeWithMap(text: string | null | undefined): { norm: string; start: number[]; end: number[] };
export function findMatchRanges(text: string | null | undefined, terms: readonly string[]): Array<[number, number]>;
export function matchSnippet(text: string | null | undefined, terms: readonly string[], options?: { before?: number; length?: number }): string;
