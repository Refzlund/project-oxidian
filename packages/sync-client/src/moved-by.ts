/** Something renamed: one file on its own (`file`), or a folder with all that is in it. */
export interface Move {
	from: string;
	to: string;
	file?: true;
}

/** Where a move brings what was at `path`: elsewhere, or nowhere else. */
export const movedOnce = (path: string, { from, to, file }: Move): string => (file ? (path === from ? to : path) : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path);

/** Where moves, one after the other, bring what was at `path`. For many paths there is `movedByAll`. */
export const movedBy = (moves: readonly Move[], path: string): string => moves.reduce(movedOnce, path);

/**
 * @description `movedBy` for a round over many paths. Each path meets only the moves that take it along: gone through one by one, thousands
 *   of files renamed on their own took seconds for a large vault, in which its window stood still.
 * @param moves - gathered once, and in order
 */
export function movedByAll(moves: readonly Move[]): (path: string) => string {
	/** The places in `moves` of each file's own, by where it begins, and those of the folders'. */
	const files = new Map<string, number[]>();
	const folders: { i: number; inside: string }[] = [];
	for (const [i, { from, file }] of moves.entries()) {
		if (!file) folders.push({ i, inside: `${from}/` });
		else if (files.has(from)) files.get(from)!.push(i);
		else files.set(from, [i]);
	}

	return (path) => {
		let at = path;
		for (let next = 0; ; ) {
			const file = files.get(at)?.find((i) => i >= next);
			const folder = folders.find(({ i, inside }) => i >= next && at.startsWith(inside))?.i;
			const first = Math.min(file ?? Infinity, folder ?? Infinity);
			if (first === Infinity) return at;
			at = movedOnce(at, moves[first]);
			next = first + 1;
		}
	};
}
