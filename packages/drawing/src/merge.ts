import type { Drawing, DrawingElement } from './model';
import type { ParsedDrawing } from './format';

/**
 * Three-way merge of two edited copies of a drawing, element by element and field by field, against the
 * version both started from. Sync uses this instead of merging the block's text letter by letter, which
 * could join two edits of a number (`"x":40` and `"x":25`) into a wrong but valid `"x":4025`.
 *
 * - An element changed on one side only takes that side's version.
 * - Changed on both: each field takes the side that changed it. A field both sides changed differently
 *   takes `ours` and is reported in `conflicts`, so nothing changes without anyone being told. A chart's
 *   definition (`chart`) is merged the same way one level down, key by key.
 * - Deleted on one side and changed on the other: kept (the change wins over the deletion), reported.
 * - Added on either side: kept. Order follows `ours`, with `theirs`' new elements after the element
 *   they came after.
 * - Lines that didn't parse (`broken`: an element of a kind this device doesn't know) are kept from both
 *   sides (`mergeBroken`).
 */
export interface MergeResult {
	drawing: ParsedDrawing;
	/** Ids of elements where both sides' changes couldn't all be kept. */
	conflicts: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A plain JSON object (not an array or null). */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Fields whose value is itself merged key by key when both sides changed it: a chart's definition, so
 * one device changing its title and another its type keeps both.
 */
const mergedByKey = new Set(['chart']);

/**
 * Three-way merge of one object's fields: each takes the side that changed it; a field both sides changed
 * differently takes `ours` and counts as a conflict.
 * @param nested - field names whose objects are merged key by key in turn (one level deep)
 */
function mergeFields(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>, nested: ReadonlySet<string>): { value: Record<string, unknown>; conflict: boolean } {
	const out: Record<string, unknown> = {};
	let conflict = false;
	const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
	for (const key of keys) {
		const b = base[key];
		const o = ours[key];
		const t = theirs[key];
		let v: unknown;
		if (same(o, t)) v = o;
		else if (same(o, b)) v = t;
		else if (same(t, b)) v = o;
		else if (nested.has(key) && isRecord(b) && isRecord(o) && isRecord(t)) {
			const inner = mergeFields(b, o, t, new Set());
			v = inner.value;
			conflict ||= inner.conflict;
		} else {
			v = o;
			conflict = true;
		}
		if (v !== undefined) out[key] = v;
	}
	return { value: out, conflict };
}

/** Merges one element changed on both sides, field by field (a chart's definition key by key). */
function mergeElement(base: DrawingElement, ours: DrawingElement, theirs: DrawingElement): { el: DrawingElement; conflict: boolean } {
	const { value, conflict } = mergeFields(base, ours, theirs, mergedByKey);
	return { el: value as DrawingElement, conflict };
}

export function mergeDrawings(base: Drawing, ours: Drawing, theirs: Drawing): MergeResult {
	const baseById = new Map(base.elements.map((el) => [el.id, el]));
	const theirsById = new Map(theirs.elements.map((el) => [el.id, el]));
	const oursById = new Map(ours.elements.map((el) => [el.id, el]));
	const conflicts: string[] = [];
	const result: DrawingElement[] = [];

	for (const o of ours.elements) {
		const b = baseById.get(o.id);
		const t = theirsById.get(o.id);
		if (!b) {
			result.push(o); // added by us (or by both: ours wins, theirs is the same id)
			if (t && !same(t, o)) conflicts.push(o.id);
			continue;
		}
		if (!t) {
			// They deleted it: gone, unless we changed it.
			if (!same(o, b)) {
				result.push(o);
				conflicts.push(o.id);
			}
			continue;
		}
		const merged = mergeElement(b, o, t);
		if (merged.conflict) conflicts.push(o.id);
		result.push(merged.el);
	}

	// Their deletions of what we changed are handled above; what we deleted and they changed comes back.
	theirs.elements.forEach((t, index) => {
		if (oursById.has(t.id)) return;
		const b = baseById.get(t.id);
		if (b && same(b, t)) return; // we deleted it, they didn't touch it
		if (b) conflicts.push(t.id);
		// After the nearest earlier element of theirs that's in the result.
		let at = -1;
		for (let i = index - 1; i >= 0 && at === -1; i--) at = result.findIndex((el) => el.id === theirs.elements[i].id);
		result.splice(at + 1, 0, t);
	});

	// (Lines that didn't parse are merged as lines, not as one header field, which kept only ours.)
	const { elements: _b, broken: baseBroken, ...baseHeader } = base;
	const { elements: _o, broken: oursBroken, ...oursHeader } = ours;
	const { elements: _t, broken: theirsBroken, ...theirsHeader } = theirs;
	const asElement = (header: object) => header as unknown as DrawingElement;
	const header = mergeElement(asElement(baseHeader), asElement(oursHeader), asElement(theirsHeader)).el;
	const drawing = { ...(header as object), elements: result } as ParsedDrawing;
	const broken = mergeBroken(linesOf(baseBroken), linesOf(oursBroken), linesOf(theirsBroken));
	if (broken.length) drawing.broken = broken;
	return { drawing, conflicts };
}

/** A drawing's lines that didn't parse (`ParsedDrawing.broken`); none when it has no such list. */
const linesOf = (broken: unknown): string[] => (Array.isArray(broken) ? broken.filter((line): line is string => typeof line === 'string') : []);

/**
 * Lines that didn't parse, from both sides: ours in order, then theirs that we don't have. A line one side
 * removed while the other kept it as it was in `base` stays removed. As `mergeBroken` in the plugin's
 * `sheets/merge.ts`.
 *
 * → KEY: a device that doesn't know an element's kind (a `comment` pin, on a device older than comments)
 *   holds it here. Keeping only one side's would drop the other device's new pins in every merge.
 */
function mergeBroken(base: readonly string[], ours: readonly string[], theirs: readonly string[]): string[] {
	const inBase = new Set(base);
	const inOurs = new Set(ours);
	const inTheirs = new Set(theirs);
	return [...ours.filter((line) => !(inBase.has(line) && !inTheirs.has(line))), ...theirs.filter((line) => !inOurs.has(line) && !inBase.has(line))];
}
