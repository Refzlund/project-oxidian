import type { FilterFile } from '../evaluate';
import { unsure } from './dates';
import { charge } from './work';

/**
 * The vault as ONE reader sees it, for following links while reading a filter as Obsidian does.
 *
 * → KEY (security): both methods answer only with files the reader may see. A hidden file must look exactly
 *   like a file that doesn't exist: never listed by `named`, `null` from `file`. Then a filter can't be used
 *   to find out whether a hidden file exists, what it's called or what it holds, because every answer is the
 *   one it would be without it.
 */
export interface FilterVault {
	/**
	 * Every file the reader may see whose name (the last part of its path, extension included), in lower case,
	 * is `name`: each by its path as the reader sees it.
	 */
	named(name: string): readonly string[];
	/** A file the reader may see, by its exact path as the reader sees it; null when there's none. */
	file(path: string): FilterFile | null;
}

const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** A link's path without its `#heading` or `#^block` (Obsidian resolves the file alone). */
export const withoutSubpath = (linkpath: string): string => (linkpath.includes('#') ? linkpath.slice(0, linkpath.indexOf('#')) : linkpath);

/**
 * @description The file a link's path leads to, as Obsidian 1.15.1's getFirstLinkpathDest finds it, among the
 *   files the reader may see (see FilterVault):
 *   1. an empty path is the linking file itself;
 *   2. candidates are the files named like the path's last part (its extension, or `.md` added when no file
 *      has the name as written); a name alone with one candidate is that one;
 *   3. a `./` or `../` path is read from the linking file's folder, then any path is tried as written from the
 *      vault's root (one leading `/` dropped); a path starting with `/` stops there;
 *   4. else the candidates whose path ends with the link's: those inside the linking file's folder first, each
 *      group shortest path first.
 *   Letter case never counts. Text is compared, not folders: `people/x` matches `Old people/x.md`, and a
 *   folder `Info` holds `Info2/x.md`, as in Obsidian.
 * @param linkpath - the link's path, `#…` already dropped by the caller where Obsidian drops it
 * @param sourcePath - the linking file's path (`""` for a link made by `link()`, `file()` and the like)
 * @returns the file's path as the reader sees it, or null when the link leads to no file they may see
 * @throws FilterEvalError when two candidates tie (the same group, the same length): Obsidian takes the one it
 *   indexed first, which only the device knows
 * @example resolveLinkpath(vault, 'Malte Arthur Refslund', 'Calendar/Dinner.md') // 'Info/People/Malte Arthur Refslund.md'
 */
export function resolveLinkpath(vault: FilterVault, linkpath: string, sourcePath: string): string | null {
	// A lookup in the vault costs a few steps (work.ts), and a step per candidate.
	charge(4);
	if (linkpath === '' && sourcePath) return vault.file(sourcePath) ? sourcePath : null;
	// Obsidian's paths outside the vault.
	if (linkpath.startsWith('file:')) return null;

	let wanted = linkpath.toLowerCase();
	let candidates: readonly string[] = [];
	if (lastPart(wanted).includes('.')) candidates = vault.named(lastPart(wanted));
	if (!candidates.length) {
		wanted = (linkpath + '.md').toLowerCase();
		candidates = vault.named(lastPart(wanted));
	}
	if (!candidates.length) return null;
	charge(candidates.length);
	if (lastPart(wanted) === wanted && candidates.length === 1) return candidates[0];

	let folder = parentOf(sourcePath).toLowerCase();
	if (wanted.startsWith('./') || wanted.startsWith('../')) {
		if (wanted.startsWith('./../')) wanted = wanted.slice(2);
		if (wanted.startsWith('./')) {
			if (folder !== '') folder += '/';
			wanted = folder + wanted.slice(2);
		} else {
			while (wanted.startsWith('../')) {
				wanted = wanted.slice(3);
				folder = parentOf(folder);
			}
			if (folder !== '') folder += '/';
			wanted = folder + wanted;
		}
		const exact = exactly(candidates, wanted);
		if (exact) return exact;
	}
	if (wanted.startsWith('/')) wanted = wanted.slice(1);
	const exact = exactly(candidates, wanted);
	if (exact) return exact;
	if (linkpath.startsWith('/')) return null;

	const near: string[] = [];
	const far: string[] = [];
	for (const path of candidates) {
		const lower = path.toLowerCase();
		if (lower.endsWith(wanted)) (lower.startsWith(folder) ? near : far).push(path);
	}
	return shortest(near.length ? near : far);
}

/**
 * The one candidate whose path is `wanted` in any letter case, null when none is.
 * @throws FilterEvalError when two are (Obsidian takes the one it indexed first)
 */
function exactly(candidates: readonly string[], wanted: string): string | null {
	const hits = candidates.filter((path) => path.toLowerCase() === wanted);
	if (hits.length > 1) return unsure('a link two files answer to');
	return hits[0] ?? null;
}

/**
 * The shortest path, null when there's none.
 * @throws FilterEvalError when two share the shortest length (see resolveLinkpath)
 */
function shortest(paths: string[]): string | null {
	if (!paths.length) return null;
	const min = Math.min(...paths.map((p) => p.length));
	const hits = paths.filter((p) => p.length === min);
	if (hits.length > 1) return unsure('a link two files answer to equally');
	return hits[0];
}
