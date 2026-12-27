/** The longest regular expression typed by somebody that's read, in characters: many times what one takes. */
const longest = 1000;
/** The most groups one inside the other that it may have. */
const deepest = 100;

/**
 * @description Whether a regular expression is longer, or nested deeper, than anybody writes one by hand. It's then
 *   taken as one that can't be read, wherever a person types one: in a filter, a base's formula or a spreadsheet.
 *   → NOTE: how often a part repeats (`{1000}`) isn't looked at: that costs nothing until it runs, and what may run
 *     bases/regex.ts decides.
 * @param flags - with `v` a class may hold classes, so there each class counts as a group does
 * @example patternTooLarge('('.repeat(101) + 'a' + ')'.repeat(101)) // true
 * @example patternTooLarge('a|'.repeat(501)) // true
 */
export function patternTooLarge(pattern: string, flags = ''): boolean {
	return pattern.length > longest || nestedTooDeep(pattern, flags);
}

/** What the regular expressions of one filter, or of one base's formulas, may take together, in characters (`PatternRoom`). */
const together = 10_000;
/** What an escape counts with the `u` or `v` flag, where `\p{L}` or `\W` is made of every character there is. */
const wide = 50;

/**
 * How much the regular expressions of one filter, or of one base's formulas, may still take. Making one ready to run costs by
 * its length, far more than running it on a note, and again each time the server loads the filter: so all of them together
 * stay a small part of a second.
 */
export class PatternRoom {
	private left = together;

	/** Whether there's room for this one, which it then takes up. */
	takes(pattern: string, flags: string): boolean {
		const escapes = /[uv]/.test(flags) ? pattern.split('\\').length - 1 : 0;
		const costs = pattern.length + escapes * wide;
		if (costs > this.left) return false;
		this.left -= costs;
		return true;
	}
}

/** Whether its groups are nested too deep, read from its text in one pass. */
function nestedTooDeep(pattern: string, flags: string): boolean {
	const classesNest = flags.includes('v');
	let depth = 0;
	let classes = 0;
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];
		// (What an escape is followed by stands for itself.)
		if (char === '\\') i++;
		else if (char === '[' && (classes === 0 || classesNest)) {
			classes++;
			if (classesNest) depth++;
		} else if (classes > 0) {
			if (char !== ']') continue;
			classes--;
			if (classesNest) depth--;
		} else if (char === '(') depth++;
		else if (char === ')') depth--;
		if (depth > deepest) return true;
	}
	return false;
}
