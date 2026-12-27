import { FilterSyntaxError } from '../expr';
import { patternTooLarge, type PatternRoom } from '../pattern-limits';
import { unsure } from './dates';
import type { RegexValue } from './values';
import { charge } from './work';

/*
	──────────────────────────────
	   Regular expressions the server runs
	──────────────────────────────
	A filter's regular expression runs on the server for every file, and a filter comes from whoever subscribes.
	JavaScript's engine backtracks, so a pattern that can match the same text in many ways can take time
	exponential in the text's length. So a pattern runs only when its SHAPE bounds that: from its text, the
	ways each match attempt can go (`choices`: every `?`, `|` and `{m,n}` multiplies them), at most one repeat
	without a small bound (`*`, `+`, `{n,}`, more than 20), and no repeated group, back-reference or lookaround.
	A class (`[…]`) is one character, which holds only without the `v` flag: with it, a class may hold strings
	(`[\q{a|aa}]`, `\p{RGI_Emoji}`), so a `v` pattern is never run.
	Within that, an attempt from one place takes at most `choices × width` steps (`× the text` with the one
	unbounded repeat), and every place in the text is tried: that bound is charged (work.ts) before it runs.

	→ KEY (security): a pattern outside the shape, or text longer than MAX_TEXT, is unsure, never run.
	→ NOTE: the reading may refuse a pattern that is cheap (it doesn't follow every escape); it must never
	  accept one that isn't. An unclosed class or group (JavaScript refuses those first) reads as refused.
*/

/**
 * @description A regular expression as a filter or formula writes it, made ready to run: the one way a pattern becomes one.
 * @param room - what the regular expressions read together may still take
 * @throws FilterSyntaxError for one JavaScript refuses (Obsidian can't read it either), or one too long, nested too
 *   deep, or one too many (pattern-limits.ts), which is told before JavaScript is asked
 */
export function readPattern(pattern: string, flags: string, room?: PatternRoom): RegExp {
	if (patternTooLarge(pattern, flags)) throw new FilterSyntaxError('a regular expression too long or nested too deep');
	if (room && !room.takes(pattern, flags)) throw new FilterSyntaxError('more regular expressions than can be read');
	try {
		return new RegExp(pattern, flags);
	} catch {
		// PROPAGATE as a refusal to parse: the leaf is skipped (parse.ts), the one way it may go.
		throw new FilterSyntaxError(`a regular expression JavaScript refuses: /${pattern}/${flags}`);
	}
}

/** What a pattern's text says about its cost (see the section above). */
export interface PatternShape {
	/** The ways one match attempt can go, at most (a product: `a?b?` is 4). */
	choices: number;
	/** Whether it has its one repeat without a small bound. */
	unbounded: boolean;
	/** The longest stretch of pattern an attempt walks: its length, plus each bounded repeat's count. */
	width: number;
}

/** The most `choices` a pattern may have: `a?` six times over, or three two-way choices and a `{0,7}`. */
const MAX_CHOICES = 64;
/** The longest text a regular expression is run on. */
const MAX_TEXT = 1000;
/** A repeat bounded above this counts as unbounded. */
const SMALL_REPEAT = 20;
/** Steps of the engine to one unit of work (work.ts). */
const STEPS_PER_UNIT = 64;
/** A `{m}`, `{m,}` or `{m,n}` repeat, read where it starts (`lastIndex`). */
const BRACES = /\{(\d+)(,(\d*))?\}/y;

/**
 * @description The shape of a pattern, read from its text (see the section above), or null when its cost can't
 *   be bounded: a repeated group (`(…)*`, `(…){2,}`), a back-reference (`\1`, `\k<…>`), a lookaround, more than
 *   one unbounded repeat, or more than MAX_CHOICES ways to go.
 * @param pattern - the pattern's source, as JavaScript accepted it
 * @param flags - its flags: with `v`, null (see the section above)
 * @example patternShape('^\\d{4}-\\d{2}$') // { choices: 1, unbounded: false, width: 19 }
 * @example patternShape('(a|.)(a|.)(a|.)(a|.)(a|.)(a|.)(a|.)x') // null: 128 ways to go
 */
export function patternShape(pattern: string, flags = ''): PatternShape | null {
	if (flags.includes('v')) return null;
	if (/\\[1-9]|\\k</.test(pattern)) return null;
	let choices = 1;
	let unbounded = 0;
	let width = pattern.length;
	let inClass = false;
	// Whether the last thing read closed a group: a repeat after it repeats the group.
	let afterGroup = false;
	// The alternatives so far of each group open, the whole pattern's first.
	const alternatives = [1];

	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '\\') {
			i++;
			afterGroup = false;
			continue;
		}
		if (inClass) {
			if (c === ']') inClass = false;
			continue;
		}
		if (c === '[') {
			inClass = true;
			afterGroup = false;
			continue;
		}
		if (c === '(') {
			if (pattern[i + 1] === '?') {
				// `(?:`, `(?<name>`, `(?i:`: a group; `(?=`, `(?!`, `(?<=`, `(?<!`: a lookaround, refused.
				const kind = pattern[i + 2];
				const lookbehind = kind === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!');
				if (kind === '=' || kind === '!' || lookbehind) return null;
				const end = pattern.indexOf(kind === '<' ? '>' : ':', i + 2);
				if (end === -1) return null;
				i = end;
			}
			alternatives.push(1);
			afterGroup = false;
			continue;
		}
		if (c === '|') {
			alternatives[alternatives.length - 1]++;
			afterGroup = false;
			continue;
		}
		if (c === ')') {
			if (alternatives.length === 1) return null;
			choices *= alternatives.pop()!;
			afterGroup = true;
			continue;
		}

		// A repeat: `*`, `+`, `?` or `{m}`, `{m,}`, `{m,n}` (a `{` that isn't one is a character).
		let least: number;
		let most: number;
		let end = i;
		BRACES.lastIndex = i;
		const braces = c === '{' ? BRACES.exec(pattern) : null;
		if (c === '*' || c === '+' || c === '?') {
			least = c === '+' ? 1 : 0;
			most = c === '?' ? 1 : Infinity;
		} else if (braces) {
			const [whole, from, comma, to] = braces;
			least = +from;
			most = comma === undefined ? least : to === '' ? Infinity : +to;
			end = i + whole.length - 1;
		} else {
			afterGroup = false;
			continue;
		}
		if (afterGroup && most > 1) return null;
		if (most > SMALL_REPEAT) unbounded++;
		else {
			choices *= most - least + 1;
			width += most;
		}
		// A lazy repeat (`*?`, `{1,3}?`) tries the same ways in another order.
		if (pattern[end + 1] === '?') end++;
		i = end;
		afterGroup = false;
	}

	if (inClass || alternatives.length !== 1) return null;
	choices *= alternatives[0];
	if (unbounded > 1 || choices > MAX_CHOICES) return null;
	return { choices, unbounded: unbounded === 1, width };
}

/**
 * The expression, once its run on `text` is charged (see the section above).
 * @throws FilterEvalError when the pattern's shape can't be bounded, the text is longer than MAX_TEXT, or the
 *   charge is more than the work left
 */
export function regexSafety(regex: RegexValue, text: string): RegExp {
	const shape = regex.shape;
	if (!shape || text.length > MAX_TEXT) return unsure('a regular expression the server would not risk running');
	const places = text.length + 1;
	charge((places * shape.choices * (shape.unbounded ? places : 1) * shape.width) / STEPS_PER_UNIT);
	return regex.regexp;
}
