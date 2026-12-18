import { unsure } from './dates';
import { BooleanValue, BValue, DateValue, ErrorValue, LinkValue, ListValue, NullValue, NumberValue, obsidianThrows, TextValue } from './values';
import { charge } from './work';

/** A value as plain JSON: what a subscription's answer can carry. */
export type Plain = string | number | boolean | null | Plain[];

/**
 * @description A Bases value as plain JSON, for a subscription's answer: text (a tag with its `#`, a web
 *   address as written), a number, yes/no, null, and a list of those; a date as Obsidian writes it
 *   (`2026-12-09`, `2026-12-09T18:30:00`, the reader's local time), a link as its `[[…]]` text.
 * @throws BasesError for a formula that failed (Obsidian shows its error); FilterEvalError for what the server
 *   can't write as Obsidian would (a relative date, a duration, a file's links in order, a number that is no
 *   number) or doesn't write plainly (an object, a file, a regular expression)
 */
export function plain(value: BValue): Plain {
	charge(1);
	if (value instanceof NullValue) return null;
	if (value instanceof ErrorValue) return obsidianThrows(value.message);
	if (value instanceof BooleanValue) return value.data;
	if (value instanceof NumberValue) return Number.isFinite(value.data) ? value.data : unsure('a number that is no number, in JSON');
	// Before text: a link is a kind of text, and is written with its brackets.
	if (value instanceof LinkValue) return value.text();
	if (value instanceof TextValue) return value.raw();
	if (value instanceof DateValue) return value.text();
	if (value instanceof ListValue) {
		const list = value.ordered();
		const out: Plain[] = [];
		for (let i = 0; i < list.data.length; i++) out.push(plain(list.get(i)));
		return out;
	}
	return unsure(`a ${(value.constructor as typeof BValue).typeName} as plain JSON`);
}
