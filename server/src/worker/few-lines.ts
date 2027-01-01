/** Writes a line in the server's log. */
export type Line = (line: string) => void;

/** So many lines of a kind a minute are plenty to see that something is wrong. */
const MOST = 6;
const MINUTE = 60_000;

/**
 * @description The same log, but for a few lines a minute from each Worker instance: a bad minute has thousands to say the same. How many
 *   were left out is said with the first line of the next minute that has one.
 */
export function fewLines(write: Line, now: () => number = Date.now): Line {
	let minute = -1;
	let written = 0;
	let left = 0;
	return (line) => {
		const at = Math.floor(now() / MINUTE);
		if (at !== minute) [minute, written] = [at, 0];
		if (written >= MOST) return void left++;
		written++;
		write(left ? `${line} (${left} more like this weren't written down)` : line);
		left = 0;
	};
}
