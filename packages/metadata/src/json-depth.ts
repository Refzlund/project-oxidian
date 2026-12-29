/**
 * The deepest JSON is taken in, in steps down from its top: every object and every list in another is one. A filter takes the
 * most, two for each group in a group: @oxidian/filters reads none that takes over 1000 (`DEEPEST`), and with the request around it
 * that has to fit. Anything else Oxidian writes takes less than ten.
 */
export const DEEPEST_JSON = 1500;

/**
 * @description Whether a JSON text goes deeper than `DEEPEST_JSON`. Looked at in the text, before it's read, in one pass over its
 *   brackets that steps over what is in quotes.
 *   → NOTE: only of use for a text that is JSON; for any other the answer says nothing.
 * @example nestedTooDeep('{"points":[[0,0],[1,1]]}') // false: three steps
 */
export function nestedTooDeep(json: string): boolean {
	// (A step down takes two characters: most lines of a drawing needn't be looked at.)
	if (json.length <= 2 * DEEPEST_JSON) return false;
	let depth = 0;
	for (let at = 0; at < json.length; at++) {
		const code = json.charCodeAt(at);
		if (code === QUOTE) {
			at = endOfText(json, at);
			if (at === -1) return false;
		} else if (code === LIST || code === OBJECT) {
			if (++depth > DEEPEST_JSON) return true;
		} else if (code === LIST_END || code === OBJECT_END) depth--;
	}
	return false;
}

const [QUOTE, LIST, LIST_END, OBJECT, OBJECT_END] = [...'"[]{}'].map((c) => c.charCodeAt(0));

const holdsMore = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * @description What still counts of a line of a block that is nested too deep to be written again: its fields that hold no list or
 *   object in another. Nothing of a line that isn't JSON.
 * @example flatFields('{"version":2,"day":[100,240],"more":[[]]}') // { version: 2, day: [100, 240] }
 */
export function flatFields(json: string): Record<string, unknown> {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch (e) {
		// RECOVER: half a line, which says nothing.
		if (e instanceof SyntaxError) return {};
		throw e;
	}
	if (!holdsMore(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([, field]) => !(holdsMore(field) && Object.values(field).some(holdsMore))));
}

/** Where the text in quotes that starts at `from` ends: its closing quote, or -1 without one. */
function endOfText(json: string, from: number): number {
	let end = json.indexOf('"', from + 1);
	while (end !== -1) {
		let first = end;
		while (json[first - 1] === '\\') first--;
		// (Two backslashes are one that is written; an odd one is the quote's.)
		if ((end - first) % 2 === 0) return end;
		end = json.indexOf('"', end + 1);
	}
	return -1;
}
