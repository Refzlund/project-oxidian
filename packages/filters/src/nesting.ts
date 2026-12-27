/**
 * The deepest a filter or an expression is read, in steps down from its top: some hundred times what one written by hand
 * takes, and well short of where any runtime's stack ends.
 */
export const DEEPEST = 1000;

/**
 * @description Whether a filter, or the tree an expression was read into, goes deeper than `DEEPEST`: every object and
 *   every list in it is one step down. (So a group in a group is two, and each `||` of a row of them is one.) Looked at
 *   level by level, so that what is too deep can still be asked about.
 * @param root - what a filter's JSON holds, or a parsed expression: a tree, no part of it in two places
 * @example nestedTooDeep({ and: [{ or: ['a', 'b'] }] }) // false: four steps
 */
export function nestedTooDeep(root: unknown): boolean {
	let level: unknown[] = [root];
	for (let depth = 0; depth <= DEEPEST; depth++) {
		const below: unknown[] = [];
		for (const node of level) {
			if (!node || typeof node !== 'object') continue;
			for (const part of Object.values(node)) if (part && typeof part === 'object') below.push(part);
		}
		if (!below.length) return false;
		level = below;
	}
	return true;
}
