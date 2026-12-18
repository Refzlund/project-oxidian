import { unsure } from './dates';
import { BooleanValue, BValue, DateValue, ErrorValue, LinkValue, ListValue, NullValue, NumberValue, obsidianThrows, TextValue } from './values';
import { charge, chars } from './work';

/** A value as plain JSON: what a subscription's answer can carry. */
export type Plain = string | number | boolean | null | Plain[];

/**
 * The most JSON the values of one file's formulas may make together, in characters: a subscription's item is
 * stored and sent whole, so it must stay small however a formula multiplies a text.
 */
export const PLAIN_MAX = 64 * 1024;

/** The characters a plain value may still take (see PLAIN_MAX); shared by one file's formulas. */
export interface Room {
	left: number;
}

/**
 * @description A Bases value as plain JSON, for a subscription's answer: text (a tag with its `#`, a web
 *   address as written), a number, yes/no, null, and a list of those; a date as Obsidian writes it
 *   (`2026-12-09`, `2026-12-09T18:30:00`, the reader's local time), a link as its `[[…]]` text. Each part is
 *   charged as written (work.ts) and takes its length from `room`.
 * @param room - what the JSON may still take; spent here
 * @throws BasesError for a formula that failed (Obsidian shows its error); FilterEvalError for what the server
 *   can't write as Obsidian would (a relative date, a duration, a file's links or tags in order, a number that is
 *   no number), doesn't write plainly (an object, a file, a regular expression), or past `room`
 */
export function plain(value: BValue, room: Room): Plain {
	charge(1);
	// Each part at its longest, with a comma: `false,`, and a number such as `-0.0000012345678901234567,`.
	if (value instanceof NullValue) return taking(room, 5, null);
	if (value instanceof ErrorValue) return obsidianThrows(value.message);
	if (value instanceof BooleanValue) return taking(room, 6, value.data);
	if (value instanceof NumberValue) return Number.isFinite(value.data) ? taking(room, 26, value.data) : unsure('a number that is no number, in JSON');
	// Before text: a link is a kind of text, and is written with its brackets.
	if (value instanceof LinkValue) return text(room, value.text());
	if (value instanceof TextValue) return text(room, value.raw());
	if (value instanceof DateValue) return text(room, value.text());
	if (value instanceof ListValue) {
		const list = value.ordered();
		const out: Plain[] = [];
		// Its brackets.
		taking(room, 2, null);
		for (let i = 0; i < list.data.length; i++) out.push(plain(list.get(i), room));
		return out;
	}
	return unsure(`a ${(value.constructor as typeof BValue).typeName} as plain JSON`);
}

/** Text written into the JSON: charged for its characters, and measured as JSON writes it, escapes and a comma. */
function text(room: Room, written: string): string {
	chars(written.length);
	return taking(room, JSON.stringify(written).length + 1, written);
}

/**
 * `value`, once `size` characters are taken from `room`.
 * @throws FilterEvalError past the room left
 */
function taking<T>(room: Room, size: number, value: T): T {
	room.left -= size;
	if (room.left < 0) unsure('formula values too long to send');
	return value;
}
