import type { FilterFile } from '../evaluate';
import { addDuration, DAY, parseDateText, parseDuration, printDate, printTime, toInstant, toWall, unsure, type DurationParts, type OffsetAt } from './dates';
import { resolveLinkpath, withoutSubpath, type FilterVault } from './links';

/*
	──────────────────────────────
	   Obsidian's Bases values
	──────────────────────────────
	One class per value type of Obsidian 1.15.1's Bases, in its hierarchy: a Link, a URL and a Tag are kinds of
	String, so a text method works on them and `instanceof TextValue` holds where Obsidian's type checks hold.
	Each answers as Obsidian's does, or throws `unsure` where the server can't be sure it would.

	→ KEY: two kinds of throw. `unsure` (FilterEvalError): the server doesn't know what Obsidian answers, and a
	  lenient match counts the leaf as unknown. `obsidianThrows` (BasesError): Obsidian itself throws here, and
	  its view leaves the file out.
	→ GOTCHA: lists and objects keep their RAW items and type each the first time it's read, keeping the typed
	  value in place, as Obsidian's do. Methods that copy raw items (slice, flat, sort…) make plain lists whose
	  text is text, not a date or a link, unless an item was read before; that is Obsidian's behaviour too.
	→ GOTCHA: a file's links and tags as the server keeps them (`file.links`, `file.tags`) lose repeats, order,
	  a link's `#heading` and its display text: they're `unordered` lists and `stripped` links, which answer
	  what those losses can't change (membership, emptiness, resolving) and are unsure for the rest.
*/

/** What values need from the evaluation: the time, the reader's time zone and the vault. */
export interface BasesEnv {
	/** Now, as an instant (ms). */
	now: number;
	offsetAt: OffsetAt;
	/** The vault as the reader sees it; null when the caller gave none (following a link is then unsure). */
	vault: FilterVault | null;
}

/** Obsidian 1.15.1 itself throws here: a filter leaf that does leaves its file out of the view. */
export class BasesError extends Error {}

/** @throws BasesError always, for where Obsidian throws (see the section's KEY) */
export function obsidianThrows(message: string): never {
	throw new BasesError(message);
}

/** The longest text or list the server builds before giving up (unsure): a filter must not exhaust memory. */
export const MAX_SIZE = 1_000_000;

/** Any Bases value. Obsidian's `Any`. */
export abstract class BValue {
	static typeName = 'Any';
	/** Whether the value counts as true (`if`, `&&`, a filter leaf). */
	abstract isTruthy(): boolean;
	/**
	 * The value as Obsidian writes it as text (`toString()`, `+` with text).
	 * @throws FilterEvalError where that depends on the device's language or on what the server lost
	 */
	abstract text(): string;
	/** A field (`x.name`): the value, or null when the type has none (Obsidian then throws). */
	field(_name: string): BValue | null {
		return null;
	}
	/** Obsidian's `equals`, called only with a value of the same class. */
	same(_other: BValue): boolean {
		return false;
	}
	/** One direction of Obsidian's `looseEquals`; `looseEquals` asks both. */
	loose(_other: BValue): boolean {
		return false;
	}
}

/** No value: a missing property, a failed lookup. */
export class NullValue extends BValue {
	static typeName = 'Null';
	isTruthy(): boolean {
		return false;
	}
	text(): string {
		return 'null';
	}
	same(): boolean {
		return true;
	}
}
export const NULL = new NullValue();

/** A formula that failed, kept so other formulas reading it fail too; never seen by a filter leaf. */
export class ErrorValue extends BValue {
	static typeName = 'Error';
	constructor(readonly message: string) {
		super();
	}
	isTruthy(): boolean {
		return false;
	}
	text(): string {
		return `Error: ${this.message}`;
	}
	same(other: BValue): boolean {
		return (other as ErrorValue).message === this.message;
	}
}

/** Text, a number or yes/no: compared loosely with JavaScript's own `==` (`1 == "1"`, `"" == 0`). */
export abstract class PrimitiveValue<T extends string | number | boolean> extends BValue {
	constructor(readonly data: T) {
		super();
	}
	/** The value's data, for reading it as text or a number. */
	raw(): T {
		return this.data;
	}
	isTruthy(): boolean {
		return !!this.raw();
	}
	text(): string {
		return String(this.raw());
	}
	same(other: BValue): boolean {
		return (other as PrimitiveValue<T>).raw() === this.raw();
	}
	loose(other: BValue): boolean {
		if (other instanceof LinkValue && other.stripped && typeof this.raw() === 'string') return other.writtenAs(this.raw() as string);
		// Loose on purpose: Obsidian's own rule for its text, number and yes/no values.
		return other instanceof PrimitiveValue && this.raw() == other.raw();
	}
}

export class TextValue extends PrimitiveValue<string> {
	static typeName = 'String';
	text(): string {
		return this.raw();
	}
	field(name: string): BValue | null {
		return name.toLowerCase() === 'length' ? new NumberValue(this.raw().length) : null;
	}
}

export class NumberValue extends PrimitiveValue<number> {
	static typeName = 'Number';
}

export class BooleanValue extends PrimitiveValue<boolean> {
	static typeName = 'Boolean';
}

export const bool = (b: boolean): BooleanValue => new BooleanValue(b);

/** A tag, always with its `#`. Matches a tag it names or nests (`#a` matches `#A/b`), any letter case. */
export class TagValue extends TextValue {
	readonly lower: string;
	constructor(tag: string) {
		super(tag.charAt(0) === '#' ? tag : '#' + tag);
		this.lower = this.data.toLowerCase();
	}
	/** Whether this tag is `target` or nested under it; only text names a tag. */
	matches(target: BValue): boolean {
		if (!(target instanceof TextValue)) return false;
		const raw = target.raw();
		const want = target instanceof TagValue ? target.lower : (raw.charAt(0) === '#' ? raw : '#' + raw).toLowerCase();
		return this.lower.startsWith(want) && (this.lower.length === want.length || this.lower.charAt(want.length) === '/');
	}
}

/** A web address, with the text it shows (`link("https://…", "Site")`). */
export class UrlValue extends TextValue {
	static typeName = 'URL';
	constructor(
		url: string,
		readonly display: BValue | null
	) {
		super(url);
	}
	same(other: BValue): boolean {
		return super.same(other) && strictEquals(this.display, (other as UrlValue).display);
	}
}

/**
 * A link to a file: its path as written (`data`), the file it's written in (its links resolve from there) and
 * the text it shows. `stripped`: read from the server's facts, which keep no `#heading` and no display text.
 */
export class LinkValue extends TextValue {
	static typeName = 'Link';
	constructor(
		path: string,
		readonly sourcePath: string,
		readonly display: BValue | null,
		readonly env: BasesEnv,
		readonly stripped = false
	) {
		super(path);
	}

	/** A `[[path|display]]` text as a link written in `sourcePath`, null for any other text. */
	static parse(text: string, sourcePath: string, env: BasesEnv): LinkValue | null {
		if (!text.startsWith('[[') || !text.endsWith(']]')) return null;
		let inner = text.slice(2, -2);
		let display: BValue | null = null;
		const bar = inner.lastIndexOf('|');
		if (bar !== -1) {
			display = new TextValue(inner.slice(bar + 1));
			inner = inner.slice(0, bar);
		}
		return new LinkValue(inner, sourcePath, display, env);
	}

	raw(): string {
		if (this.stripped) unsure("a link's text as written, which the server doesn't keep");
		return this.data;
	}
	isTruthy(): boolean {
		return true;
	}
	text(): string {
		return `[[${this.raw()}${this.display ? '|' + this.display.text() : ''}]]`;
	}
	same(other: BValue): boolean {
		const link = other as LinkValue;
		if (this.sourcePath !== link.sourcePath || !this.writtenLike(link)) return false;
		if (this.stripped || link.stripped) return unsure("a link's display text, which the server doesn't keep");
		return strictEquals(this.display, link.display);
	}

	/**
	 * Whether the link is written as `text` (its path, `#…` included). A stripped link's text lost its `#…`, so
	 * it's certainly not written so when its path differs from `text`'s path, and unsure when they're alike.
	 */
	writtenAs(text: string): boolean {
		if (!this.stripped) return this.data === text;
		return this.data !== withoutSubpath(text) ? false : unsure("a link's text as written, which the server doesn't keep");
	}

	/** Whether two links are written alike (`writtenAs` from either side). */
	writtenLike(other: LinkValue): boolean {
		if (!other.stripped) return this.writtenAs(other.data);
		if (!this.stripped) return other.writtenAs(this.data);
		return this.data !== other.data ? false : unsure("a link's text as written, which the server doesn't keep");
	}

	/**
	 * The path of the file this link leads to among those the reader may see, or null.
	 * @throws FilterEvalError without a vault, or where two files tie (resolveLinkpath)
	 */
	resolve(): string | null {
		if (!this.env.vault) return unsure('following a link without the vault');
		return resolveLinkpath(this.env.vault, withoutSubpath(this.data), this.sourcePath);
	}

	/**
	 * Equal to another link when both lead to the same file, or, when either leads nowhere, when they're
	 * written alike (display text never counts); to text that is a `[[link]]` the same way; to a file it leads to.
	 */
	loose(other: BValue): boolean {
		if (other instanceof LinkValue) {
			const mine = this.resolve();
			const theirs = other.resolve();
			return mine && theirs ? mine === theirs : this.writtenLike(other);
		}
		if (other instanceof TextValue) {
			const link = LinkValue.parse(other.raw(), '', this.env);
			if (link) return this.loose(link);
		}
		return other instanceof FileValue ? this.resolve() === other.file.path : false;
	}
}

/** How a list or object types a raw item the first time it's read: by its key (a property name) and value. */
export type Typer = (key: string | number, raw: unknown) => BValue;

/** A raw value as Obsidian types a value with no property behind it (its plain conversion). */
export function plainValue(raw: unknown): BValue {
	if (raw === null || raw === undefined) return NULL;
	if (typeof raw === 'string') return new TextValue(raw);
	if (typeof raw === 'number') return new NumberValue(raw);
	if (typeof raw === 'boolean') return new BooleanValue(raw);
	if (Array.isArray(raw)) return new ListValue(raw.slice());
	if (typeof raw === 'object') return new ObjectValue({ ...(raw as Record<string, unknown>) });
	return unsure('a value of an unknown kind');
}

export const plainTyper: Typer = (_key, raw) => plainValue(raw);

/** Text Obsidian reads as a web address: no space, a URL the browser parses, and not a script or data URL. */
function isUrlText(text: string): boolean {
	if (!text || text.includes(' ')) return false;
	let protocol: string;
	try {
		protocol = new URL(text).protocol;
	} catch {
		// RECOVER: not a URL is an answer here (the text stays text), as in Obsidian.
		return false;
	}
	return protocol !== 'javascript:' && protocol !== 'vbscript:' && protocol !== 'data:';
}

/**
 * How Obsidian types a note's property values (and the items and fields inside them): a `tags` key's text or
 * texts are tags; other text is a link (`[[x]]`), a web address, a date, or text, in that order.
 * @param sourcePath - the note's path: its links resolve from there
 */
export function frontmatterTyper(sourcePath: string, env: BasesEnv): Typer {
	const typer: Typer = (key, raw) => {
		if (typeof key === 'string' && key.toLowerCase() === 'tags') {
			if (Array.isArray(raw) && raw.every((t) => t === null || t === undefined || typeof t === 'string')) {
				// Obsidian fails on an empty item while making the tags; whether it throws or skips is the device's.
				if (raw.some((t) => t === null || t === undefined)) return unsure('a tags list with an empty item');
				return new TagListValue(raw as string[]);
			}
			if (typeof raw === 'string') return new TagListValue([raw]);
		}
		if (typeof raw === 'string') {
			const link = LinkValue.parse(raw, sourcePath, env);
			if (link) return link;
			if (isUrlText(raw)) return new UrlValue(raw, null);
			const date = parseDateText(raw, env.offsetAt);
			if (date) return new DateValue(date.instant, date.time, env);
		}
		const value = plainValue(raw);
		if (value instanceof ListValue || value instanceof ObjectValue) value.typer = typer;
		return value;
	};
	return typer;
}

/**
 * A list. `unordered`: read from the server's facts, which drop repeats and order (see the section's GOTCHA);
 * only membership and emptiness are answered for one.
 */
export class ListValue extends BValue {
	static typeName = 'List';
	constructor(
		public data: unknown[],
		public typer: Typer = plainTyper,
		readonly unordered = false
	) {
		super();
		if (data.length > MAX_SIZE) unsure('a list too long to build');
	}

	/** @throws FilterEvalError for an unordered list, whose order and length the server doesn't know */
	ordered(): this {
		if (this.unordered) unsure("the order or length of a file's links or tags");
		return this;
	}
	length(): number {
		return this.ordered().data.length;
	}
	/** Item `i`, typed and kept typed on first read; NULL past either end. */
	get(i: number): BValue {
		const raw = this.data[i];
		if (raw === null || raw === undefined) return NULL;
		if (raw instanceof BValue) return raw;
		const typed = this.typer(i, raw);
		this.data[i] = typed;
		return typed;
	}
	/** Whether any item loosely equals `value`. */
	includes(value: BValue): boolean {
		for (let i = 0; i < this.data.length; i++) if (looseEquals(value, this.get(i))) return true;
		return false;
	}
	isTruthy(): boolean {
		return this.data.length > 0;
	}
	text(): string {
		return this.join(', ');
	}
	/** The items as text, joined: raw text, numbers and yes/no as they are, typed values as their text. */
	join(separator: string): string {
		const parts: string[] = [];
		for (let i = 0; i < this.ordered().data.length; i++) {
			const raw = this.data[i];
			parts.push(typeof raw === 'string' || typeof raw === 'boolean' || typeof raw === 'number' ? String(raw) : this.get(i).text());
		}
		return capped(parts.join(separator));
	}
	field(name: string): BValue | null {
		return name.toLowerCase() === 'length' ? new NumberValue(this.length()) : null;
	}
	same(other: BValue): boolean {
		return this.compare(other as ListValue, strictEquals);
	}
	loose(other: BValue): boolean {
		if (other instanceof ListValue) return this.compare(other, looseEquals);
		return this.length() === 1 && looseEquals(this.get(0), other);
	}
	/** Item by item, the same length, raw items alike counting as equal without being typed. */
	private compare(other: ListValue, equal: (a: BValue, b: BValue) => boolean): boolean {
		const mine = this.ordered().data;
		const theirs = other.ordered().data;
		if (mine === theirs) return true;
		if (mine.length !== theirs.length) return false;
		for (let i = 0; i < mine.length; i++) if (mine[i] !== theirs[i] && !equal(this.get(i), other.get(i))) return false;
		return true;
	}
}

/** Tags (`file.tags`, a `tags` property): `contains` asks whether a tag names or nests one of them. */
export class TagListValue extends ListValue {
	constructor(tags: string[], unordered = false) {
		super(
			tags.map((t) => new TagValue(t)),
			plainTyper,
			unordered
		);
	}
	includes(value: BValue): boolean {
		return this.data.some((t) => (t as TagValue).matches(value));
	}
}

/** An object (a property holding a map, `file.properties`): keys read in any letter case. */
export class ObjectValue extends BValue {
	static typeName = 'Object';
	constructor(
		public data: Record<string, unknown>,
		public typer: Typer = plainTyper
	) {
		super();
	}
	keys(): string[] {
		return Object.keys(this.data);
	}
	/** The value at exactly `key`, typed and kept typed on first read; NULL when there's none. */
	get(key: string): BValue {
		if (!Object.hasOwn(this.data, key)) return NULL;
		const raw = this.data[key];
		if (raw instanceof BValue) return raw;
		const typed = this.typer(key, raw);
		this.data[key] = typed;
		return typed;
	}
	/** The value at `key` as written, else at the first key equal to it in any letter case. */
	getInsensitive(key: string): BValue {
		if (Object.hasOwn(this.data, key)) return this.get(key);
		const lower = key.toLowerCase();
		return this.get(this.keys().find((k) => k.toLowerCase() === lower) ?? key);
	}
	isTruthy(): boolean {
		return this.keys().length > 0;
	}
	text(): string {
		const texts: Record<string, string> = {};
		for (const key of this.keys()) texts[key] = this.get(key).text();
		return capped(JSON.stringify(texts));
	}
	field(name: string): BValue {
		return this.getInsensitive(name);
	}
	same(other: BValue): boolean {
		const theirs = other as ObjectValue;
		const keys = this.keys();
		if (keys.length !== theirs.keys().length || !keys.every((k) => Object.hasOwn(theirs.data, k))) return false;
		return keys.every((k) => strictEquals(this.get(k), theirs.get(k)));
	}
}

/** A regular expression literal. `safe`: cheap enough for the server to run (see `regexSafety`). */
export class RegexValue extends BValue {
	static typeName = 'RegExp';
	constructor(
		readonly regexp: RegExp,
		readonly safe: boolean
	) {
		super();
	}
	isTruthy(): boolean {
		return true;
	}
	text(): string {
		return this.regexp.toString();
	}
}

/**
 * A date, or a date and time: an instant read through the reader's time zone (dates.ts). `relative`: made by
 * `relative()`, whose text is in the device's language.
 */
export class DateValue extends BValue {
	static typeName = 'Date';
	constructor(
		readonly instant: number,
		readonly time: boolean,
		readonly env: BasesEnv,
		readonly relative = false
	) {
		super();
	}
	static fromWall(wall: number, time: boolean, env: BasesEnv): DateValue {
		return new DateValue(toInstant(wall, env.offsetAt), time, env);
	}
	/** The date's local wall-clock time (dates.ts). */
	get wall(): number {
		return toWall(this.instant, this.env.offsetAt);
	}
	/** The same day at local midnight, without a time; itself when it has none. */
	dateOnly(): DateValue {
		return this.time ? DateValue.fromWall(Math.floor(this.wall / DAY) * DAY, false, this.env) : this;
	}
	isTruthy(): boolean {
		return true;
	}
	text(): string {
		if (this.relative) unsure('a relative date as text, in the device\'s language');
		return this.time ? `${printDate(this.wall)}T${printTime(this.wall)}` : printDate(this.wall);
	}
	same(other: BValue): boolean {
		const date = other as DateValue;
		return this.time === date.time && this.instant === date.instant;
	}
	/** Equal to a date (or text that is one) at the same moment, or on the same day when either has no time. */
	loose(other: BValue): boolean {
		let date: BValue = other;
		if (other instanceof TextValue) {
			const parsed = parseDateText(other.raw(), this.env.offsetAt);
			if (parsed) date = new DateValue(parsed.instant, parsed.time, this.env);
		}
		if (!(date instanceof DateValue)) return false;
		if (!this.time || !date.time) return this.dateOnly().instant === date.dateOnly().instant;
		return this.instant === date.instant;
	}
	field(name: string): BValue | null {
		const d = new Date(this.wall);
		switch (name.toLowerCase()) {
			case 'year':
				return new NumberValue(d.getUTCFullYear());
			case 'month':
				return new NumberValue(d.getUTCMonth() + 1);
			case 'day':
				return new NumberValue(d.getUTCDate());
			case 'hour':
				return new NumberValue(d.getUTCHours());
			case 'minute':
				return new NumberValue(d.getUTCMinutes());
			case 'second':
				return new NumberValue(d.getUTCSeconds());
			case 'millisecond':
				return new NumberValue(d.getUTCMilliseconds());
			case 'timestamp':
				return new NumberValue(this.instant);
		}
		return null;
	}
}

/** A length of time in calendar parts (a month is a month, not 30 days). */
export class DurationValue extends BValue {
	static typeName = 'Duration';
	constructor(
		readonly parts: DurationParts,
		readonly env: BasesEnv
	) {
		super();
	}
	static fromMs(ms: number, env: BasesEnv): DurationValue {
		return new DurationValue({ years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0, milliseconds: ms }, env);
	}
	/** The date moved by this duration (`sign` -1 subtracts). */
	addTo(date: DateValue, sign: 1 | -1): DateValue {
		const moved = addDuration(date.instant, this.parts, sign, this.env.offsetAt);
		return new DateValue(moved.instant, date.time || moved.timed, this.env);
	}
	/** Its length in milliseconds counted from now, as Obsidian counts it (a month from now, a day across a clock change). */
	ms(): number {
		return addDuration(this.env.now, this.parts, 1, this.env.offsetAt).instant - this.env.now;
	}
	isTruthy(): boolean {
		return Object.values(this.parts).some((n) => n !== 0);
	}
	text(): string {
		return unsure("a duration as text, in the device's language");
	}
	same(other: BValue): boolean {
		const theirs = (other as DurationValue).parts;
		return (Object.keys(this.parts) as (keyof DurationParts)[]).every((k) => this.parts[k] === theirs[k]);
	}
	loose(other: BValue): boolean {
		let duration: BValue = other;
		if (other instanceof TextValue) {
			const parsed = parseDurationValue(other.raw(), this.env);
			if (parsed) duration = parsed;
		}
		return duration instanceof DurationValue && this.ms() === duration.ms();
	}
	/** Its length in a unit, counted from now as moment.js counts it: days and weeks by the clock on the wall. */
	field(name: string): BValue | null {
		const unit = name.toLowerCase();
		if (unit === 'years' || unit === 'months') return unsure('a duration in months or years');
		const start = this.env.now;
		const end = addDuration(start, this.parts, 1, this.env.offsetAt).instant;
		const elapsed = end - start;
		const onTheWall = toWall(end, this.env.offsetAt) - toWall(start, this.env.offsetAt);
		switch (unit) {
			case 'weeks':
				return new NumberValue(onTheWall / (7 * DAY));
			case 'days':
				return new NumberValue(onTheWall / DAY);
			case 'hours':
				return new NumberValue(elapsed / 3_600_000);
			case 'minutes':
				return new NumberValue(elapsed / 60_000);
			case 'seconds':
				return new NumberValue(elapsed / 1000);
			case 'milliseconds':
				return new NumberValue(elapsed);
		}
		return null;
	}
}

/** Text as a duration value, or null when it isn't one (dates.ts, parseDuration). */
export function parseDurationValue(text: string, env: BasesEnv): DurationValue | null {
	const parts = parseDuration(text);
	return parts ? new DurationValue(parts, env) : null;
}

/**
 * A file, as `file`, `file(…)` or `link.asFile()` give it. Its links, tags and properties come from the
 * server's facts of it, and only a note (`.md`) has any, as in Obsidian.
 */
export class FileValue extends BValue {
	static typeName = 'File';
	private links?: ListValue;
	private embeds?: ListValue;
	private tags?: TagListValue;
	private props?: ObjectValue;
	constructor(
		readonly file: FilterFile,
		readonly env: BasesEnv
	) {
		super();
	}

	/** The extension in lower case, as Obsidian has it (`Meeting.MD` is a note). */
	ext(): string {
		const name = lastPart(this.file.path);
		const dot = name.lastIndexOf('.');
		return dot <= 0 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase();
	}
	private isNote(): boolean {
		return this.ext() === 'md';
	}
	private facts() {
		if (this.file.unread) unsure("a note whose properties the server couldn't read");
		return this.file.facts;
	}

	/** Its links, embeds included: `stripped` links in an `unordered` list (see the section's GOTCHA). */
	getLinks(): ListValue {
		if (this.links) return this.links;
		if (this.ext() === 'canvas') unsure("a canvas's links");
		const facts = this.isNote() ? this.facts() : null;
		const targets = facts ? [...facts.links, ...facts.embeds] : [];
		this.links = new ListValue(
			targets.map((t) => new LinkValue(t, this.file.path, null, this.env, true)),
			plainTyper,
			true
		);
		return this.links;
	}
	getEmbeds(): ListValue {
		if (this.embeds) return this.embeds;
		if (this.ext() === 'canvas') unsure("a canvas's embeds");
		const facts = this.isNote() ? this.facts() : null;
		this.embeds = new ListValue(
			(facts?.embeds ?? []).map((t) => new LinkValue(t, this.file.path, null, this.env, true)),
			plainTyper,
			true
		);
		return this.embeds;
	}
	getTags(): TagListValue {
		if (this.tags) return this.tags;
		const facts = this.isNote() ? this.facts() : null;
		if (facts && !frontmatterTagsAsObsidian(facts.properties)) unsure('a note whose tags Obsidian reads differently');
		this.tags = new TagListValue(facts?.tags ?? [], true);
		return this.tags;
	}
	getProps(): ObjectValue {
		if (this.props) return this.props;
		const properties = this.isNote() ? this.facts().properties : {};
		this.props = new ObjectValue({ ...properties }, frontmatterTyper(this.file.path, this.env));
		return this.props;
	}

	isTruthy(): boolean {
		return true;
	}
	text(): string {
		return this.file.path;
	}
	same(other: BValue): boolean {
		return (other as FileValue).file.path === this.file.path;
	}
	loose(other: BValue): boolean {
		if (other instanceof LinkValue) return other.writtenAs(this.file.path);
		return other instanceof TextValue && this.file.path === other.raw();
	}
	field(name: string): BValue | null {
		const path = this.file.path;
		const name_ = lastPart(path);
		const ext = this.ext();
		const dot = name_.lastIndexOf('.');
		const basename = dot <= 0 || dot === name_.length - 1 ? name_ : name_.slice(0, dot);
		switch (name.toLowerCase()) {
			case 'file':
				return this;
			case 'name':
				// Obsidian's getShortName(): a note's basename, any other file's whole name.
				return new TextValue(ext === 'md' ? basename : name_);
			case 'basename':
				return new TextValue(basename);
			case 'fullname':
				return new TextValue(name_);
			case 'path':
				return new TextValue(path);
			case 'folder':
				return new TextValue(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/');
			case 'ext':
				return new TextValue(ext);
			case 'size':
				return this.file.size === undefined ? unsure("a file's size") : new NumberValue(this.file.size);
			case 'mtime':
				return this.file.mtime === undefined ? unsure("a file's modified time") : new DateValue(this.file.mtime, true, this.env);
			case 'ctime':
				// The device's creation time, which no device sends.
				return unsure('file.ctime');
			case 'backlinks':
				// Every file's links resolved against this one: too costly to work out per file.
				return unsure('file.backlinks');
			case 'links':
				return this.getLinks();
			case 'embeds':
				return this.getEmbeds();
			case 'tags':
				return this.getTags();
			case 'properties':
				return this.getProps();
		}
		return null;
	}
}

const lastPart = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Whether the server read a note's frontmatter tags into its facts as Obsidian 1.15.1 does (its
 * parseFrontMatterTags). Obsidian reads one `tags` key (any case), keeps texts only, trims them, drops those with
 * a space and never splits on commas; the server also reads `tag`, splits on spaces and commas, reads numbers,
 * strips every leading `#` and drops all-digit tags. They agree when every text holds one tag either way.
 */
export function frontmatterTagsAsObsidian(properties: Record<string, unknown>): boolean {
	const keys = Object.keys(properties).filter((k) => /^tags?$/i.test(k));
	if (keys.length === 0) return true;
	if (keys.length > 1 || keys[0].toLowerCase() !== 'tags') return false;
	const value = properties[keys[0]];
	const items = Array.isArray(value) ? value : [value];
	return items.every((item) => {
		// Neither reads anything else from a list (null, yes/no, an object); a number only the server reads.
		if (typeof item === 'number') return false;
		if (typeof item !== 'string') return true;
		const text = item.trim();
		if (text === '') return true;
		// One tag, at most one `#` before it, not all digits: the server keeps exactly what Obsidian does.
		return !/[\s,]/.test(text) && !text.startsWith('##') && /[^0-9]/.test(text.replace(/^#/, ''));
	});
}

/** Obsidian's `equals` across values: the same value, or the same class and equal. */
export function strictEquals(a: BValue | null, b: BValue | null): boolean {
	if (a === b) return true;
	return !!a && !!b && a.constructor === b.constructor && a.same(b);
}

/** Obsidian's `==`: the same value, or equal as `strictEquals`, or loosely equal from either side. */
export function looseEquals(a: BValue, b: BValue): boolean {
	if (a === b) return true;
	if (a.constructor === b.constructor && a.same(b)) return true;
	return a.loose(b) || b.loose(a);
}

/** @throws FilterEvalError for text longer than MAX_SIZE: a filter must not exhaust the server's memory */
export function capped(text: string): string {
	if (text.length > MAX_SIZE) unsure('a text too long to build');
	return text;
}
