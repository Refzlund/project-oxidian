import type { AgentReach } from '@oxidian/access';
import { hiddenFromAgents } from '@oxidian/paths';
import { pathKey } from './rows';

/** Part of the files table in `path_key` order: `start` and what follows, up to but without `end`. */
export interface KeyRange {
	start: string;
	end: string;
}

/** The order SQLite keeps `path_key` in: by UTF-8 bytes. JavaScript's own puts the characters above U+FFFF too early. */
export function compareKeys(a: string, b: string): number {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const x = a.charCodeAt(i);
		const y = b.charCodeAt(i);
		if (x === y) continue;
		const pair = (unit: number) => unit >= 0xd800 && unit <= 0xdfff;
		return pair(x) === pair(y) ? x - y : pair(x) ? 1 : -1;
	}
	return a.length - b.length;
}

/** Everything below a folder. Every shared path's key starts with NUL (`pathKey`), and `0` is what follows `/`. */
const below = (folder: string): KeyRange =>
	folder === '' ? { start: '\u0000', end: '\u0001' } : { start: pathKey(`${folder}/`, 'vault', ''), end: pathKey(`${folder}0`, 'vault', '') };

/** A file at exactly this path: a workspace may be given one, as if it were a folder (`agentFolderLevel`). */
const exactly = (path: string): KeyRange => ({ start: pathKey(path, 'vault', ''), end: `${pathKey(path, 'vault', '')}\u0001` });

/** Hidden folders and files at the top of the vault, which nobody sees through the tools. */
const HIDDEN_TOP: KeyRange = { start: '\u0000.', end: '\u0000/' };

/**
 * @description The parts of the files table that can hold a file below `folder` which a workspace's folders let it see, in
 *   order and apart from each other: the nearest folder decides, as in `agentFolderLevel`.
 *   → KEY: only for reading less. What is in a range is still asked about file by file; what is left out must be hidden.
 * @param reach - what the workspace was given; undefined: a person, whom folders don't limit
 */
export function keyRanges(folder: string, reach: AgentReach | undefined): KeyRange[] {
	const whole = below(folder);
	const given: (KeyRange & { depth: number; seen: boolean })[] = [{ ...HIDDEN_TOP, depth: Infinity, seen: false }];
	for (const f of reach?.folders ?? [{ path: '', level: 'read' as const }]) {
		const depth = f.path.length;
		const seen = f.level !== 'hidden';
		// Below a folder only its hidden parts count: one named `old.pem` is a folder like any other.
		given.push({ ...below(f.path), depth, seen: seen && !hiddenFromAgents(`${f.path}/x`, reach?.hidden) });
		if (f.path !== '') given.push({ ...exactly(f.path), depth, seen: seen && !hiddenFromAgents(f.path, reach?.hidden) });
	}

	const inside = (key: string) => compareKeys(key, whole.start) > 0 && compareKeys(key, whole.end) < 0;
	const cuts = [...new Set([whole.start, whole.end, ...given.flatMap((g) => [g.start, g.end]).filter(inside)])].sort(compareKeys);
	const out: KeyRange[] = [];
	for (let i = 0; i + 1 < cuts.length; i++) {
		const [start, end] = [cuts[i], cuts[i + 1]];
		let nearest: (typeof given)[number] | null = null;
		for (const g of given) if (compareKeys(g.start, start) <= 0 && compareKeys(g.end, start) > 0 && (!nearest || g.depth > nearest.depth)) nearest = g;
		if (!nearest?.seen) continue;
		const last = out.at(-1);
		if (last?.end === start) last.end = end;
		else out.push({ start, end });
	}
	return out;
}
