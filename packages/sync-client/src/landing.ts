import type { Stat } from './ports';

/**
 * How often `VaultFs.write` asks where an arrived file goes before it gives up. Each answer already leaves a file that
 * changed where it is, so more than two or three means something the answers can't see (a folder with the file's name).
 */
export const LANDING_TRIES = 6;

/** Whether two looks at a path saw the same file, by size and time (null: no file). */
export function sameStat(a: Stat | null, b: Stat | null): boolean {
	return a === null || b === null ? a === b : a.mtime === b.mtime && a.size === b.size;
}
