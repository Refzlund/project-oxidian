import { LIMITS } from '@oxidian/protocol';

/**
 * The deepest a filter or an expression is read, in steps down from its top: some hundred times what one written by hand
 * takes, and well short of where any runtime's stack ends.
 */
export const DEEPEST = 1000;

/**
 * @description Why a filter is more than is read, in words for whoever wrote it; null when it isn't. Two things count: how
 *   long it is as JSON (`LIMITS.filterChars`, give or take what JSON writes of a quote in a text), and how deep it goes, where
 *   every object and every list in it is one step down, so that a group in a group is two (`DEEPEST`). Looked at level by
 *   level and no further than it may go, so that whatever is sent can be asked about.
 * @param root - what a filter's JSON holds: a tree, no part of it in two places
 * @example tooLarge({ and: [{ or: ['a', 'b'] }] }) // null: four steps, and some thirty characters
 */
export function tooLarge(root: unknown): string | null {
	let level: unknown[] = [root];
	let left: number = LIMITS.filterChars;
	for (let depth = 0; level.length; depth++) {
		if (depth > DEEPEST) return `This filter can't be read: it has groups inside groups more than ${DEEPEST / 2} deep.`;
		const below: unknown[] = [];
		for (const node of level) {
			// (The quotes, brackets and comma around a part; anything else is about as long as `false`.)
			if (typeof node === 'string') left -= node.length + 3;
			else if (!node || typeof node !== 'object') left -= 5;
			else {
				left -= 3;
				if (Array.isArray(node)) for (const part of node) below.push(part);
				else {
					for (const [name, part] of Object.entries(node)) {
						left -= name.length + 3;
						below.push(part);
					}
				}
			}
			if (left < 0) return `This filter can't be read: it's longer than ${LIMITS.filterChars.toLocaleString('en-US')} characters. Split it into several, or name folders instead of single files.`;
		}
		level = below;
	}
	return null;
}
