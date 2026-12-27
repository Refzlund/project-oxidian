import type { FilterFile } from '../evaluate';
import { FilterSyntaxError } from '../expr';
import { PatternRoom } from '../pattern-limits';
import { parseDateText, unsure } from './dates';
import { findMethod, GLOBALS, type BasesFunction } from './functions';
import { leftOf, parseBases, type BasesExpr, type BasesOp } from './parse';
import { patternShape, readPattern } from './regex';
import {
	BasesError,
	BValue,
	bool,
	DateValue,
	DurationValue,
	ErrorValue,
	FileValue,
	ListValue,
	looseEquals,
	NULL,
	NumberValue,
	ObjectValue,
	obsidianThrows,
	parseDurationValue,
	plainValue,
	RegexValue,
	TextValue,
	frontmatterTyper,
	type BasesEnv
} from './values';
import { building, charge, reading } from './work';

/*
	──────────────────────────────
	   Evaluating as Obsidian does
	──────────────────────────────
	A Bases expression evaluated for one file, as Obsidian 1.15.1 evaluates a filter leaf or formula: names are
	the file's properties (`note`), its fields (`file`), the base's formulas (`formula`) and the file the view is
	about (`this`).

	→ KEY: a formula is worked out the first time it's read, once per file, and a formula that reads itself
	  (directly or through others) fails; a failed formula fails any formula or leaf that reads it. Obsidian's own
	  errors (BasesError) are what fails here; the server's doubts (unsure) pass straight through, never cached.
	→ GOTCHA: `!` of null is null, not true, and so is a comparison with null: `!note.Missing` and
	  `!(note.Missing > 1)` are both false as filter leaves, as in Obsidian.
*/

/** Everything an evaluation reads beyond the file: the base's formulas and the file `this` names. */
export interface BasesContext extends BasesEnv {
	/** The base's `formulas:` as its YAML holds them; null when the server doesn't know the base. */
	formulas: Readonly<Record<string, unknown>> | null;
	/** The file `this` names (the base, as when it's opened in Obsidian); null when the server doesn't know it. */
	thisFile: FilterFile | null;
}

/** What a name means where an expression is evaluated. */
interface Scope {
	identifier(name: string): BValue;
}

/** A formula being worked out: reading it again before it's done is a loop. */
const RUNNING = Symbol('running');

/** One file as a filter or formula sees it: its properties, its fields, and the base's formulas worked out for it. */
export class Entry implements Scope {
	private readonly note: ObjectValue;
	readonly implicit: FileValue;
	private readonly formulaValues = new Map<string, BValue | typeof RUNNING>();

	constructor(
		readonly file: FilterFile,
		readonly ctx: Evaluation
	) {
		this.implicit = new FileValue(file, ctx.env);
		this.note = this.implicit.ext() === 'md' ? new ObjectValue({ ...file.facts.properties }, frontmatterTyper(file.path, ctx.env)) : new ObjectValue({});
	}

	identifier(name: string): BValue {
		switch (name.toLowerCase()) {
			case 'this':
				return this.ctx.thisValue();
			case 'note':
				return this.properties();
			case 'file':
				return this.implicit;
			case 'formula':
				return new FormulasValue(this);
		}
		return this.properties().getInsensitive(name);
	}

	/**
	 * Its properties, as `note` and a name alone read them: none for a file that isn't a note, as in Obsidian.
	 * @throws FilterEvalError for a note whose facts the server can't trust (FilterFile.unread)
	 */
	private properties(): ObjectValue {
		if (this.file.unread && this.implicit.ext() === 'md') unsure("a note whose properties the server couldn't read");
		return this.note;
	}

	/**
	 * A formula's value for this file, worked out once; null when the base has no formula of that name.
	 * @throws BasesError when it refers to itself; FilterEvalError when the server doesn't know the base's
	 *   formulas or can't read this one
	 */
	formula(name: string): BValue | null {
		const formulas = this.ctx.context.formulas ?? unsure(`formula.${name} without its base`);
		const key = Object.hasOwn(formulas, name) ? name : (readOnce(formulas).named.get(name.toLowerCase()) ?? name);
		const known = this.formulaValues.get(key);
		if (known === RUNNING) obsidianThrows(`the formula "${key}" refers to itself`);
		if (known) return known;
		if (!Object.hasOwn(formulas, key)) return null;
		const parsed = this.ctx.formula(key);
		this.formulaValues.set(key, RUNNING);
		let value: BValue;
		try {
			value = parsed === 'empty' ? NULL : evaluateBases(parsed, this, this.ctx);
		} catch (e) {
			if (!(e instanceof BasesError)) {
				// PROPAGATE the server's doubt: it isn't the formula's own value, so it's never kept.
				this.formulaValues.delete(key);
				throw e;
			}
			// RECOVER as Obsidian does: the formula's value is the error, which fails whatever reads it.
			value = new ErrorValue(e.message);
		}
		this.formulaValues.set(key, value);
		return value;
	}
}

/** `formula`: the base's formulas for one file. Reading one that failed fails the reader. */
class FormulasValue extends BValue {
	static typeName = 'Formulas';
	constructor(private readonly entry: Entry) {
		super();
	}
	isTruthy(): boolean {
		return true;
	}
	text(): string {
		return `Formulas${JSON.stringify(Object.keys(this.entry.ctx.context.formulas ?? unsure('formulas without their base')))}`;
	}
	field(name: string): BValue | null {
		const value = this.entry.formula(name);
		if (value instanceof ErrorValue) obsidianThrows(value.message);
		return value;
	}
}

/** `this`: the file the view is about, whose names read as that file's (`this.status`, `this.file`). */
class ThisFileValue extends FileValue {
	static typeName = 'ThisFile';
	constructor(private readonly entry: Entry) {
		super(entry.file, entry.ctx.env);
	}
	field(name: string): BValue {
		return this.entry.identifier(name);
	}
}

/** What is worked out once of a base's formulas, however many files and formulas read them. */
interface FormulasRead {
	/** Whether every formula's text is a string. */
	allText: boolean;
	/** Each formula's name by its lower case; the first where two differ in letter case only. */
	named: Map<string, string>;
	/** The parsed text of those read so far. */
	parsed: Map<string, BasesExpr | 'empty' | FilterSyntaxError>;
	/** What the regular expressions of those not read yet may still take. */
	room: PatternRoom;
}

/** By formulas object: a server batch passes the same one for every file. */
const READ = new WeakMap<object, FormulasRead>();

/** What a base's formulas are, looked through the first time one of them is read. */
function readOnce(formulas: Readonly<Record<string, unknown>>): FormulasRead {
	let read = READ.get(formulas);
	if (read) return read;
	const named = new Map<string, string>();
	let allText = true;
	for (const [name, text] of Object.entries(formulas)) {
		const lower = name.toLowerCase();
		if (!named.has(lower)) named.set(lower, name);
		if (typeof text !== 'string') allText = false;
	}
	READ.set(formulas, (read = { allText, named, parsed: new Map(), room: new PatternRoom() }));
	return read;
}

/** One evaluation: the context, the `this` entry, and parsed formulas. */
export class Evaluation {
	readonly env: BasesEnv;
	private thisEntry: Entry | null = null;
	constructor(readonly context: BasesContext) {
		this.env = context;
	}

	/** `this` (see ThisFileValue). @throws FilterEvalError when the server doesn't know the file */
	thisValue(): BValue {
		if (!this.context.thisFile) return unsure('"this" without the file the view is about');
		this.thisEntry ??= new Entry(this.context.thisFile, this);
		return new ThisFileValue(this.thisEntry);
	}

	/**
	 * A formula's parsed text; `empty` for blank text, which Obsidian reads as null.
	 * @throws FilterEvalError when any formula's text isn't a string (Obsidian refuses the whole base), or this
	 *   parser doesn't read this one (Obsidian's may)
	 */
	formula(key: string): BasesExpr | 'empty' {
		const formulas = this.context.formulas!;
		const read = readOnce(formulas);
		if (!read.allText) return unsure('a base whose formulas are not all text');
		let parsed = read.parsed.get(key);
		if (!parsed) {
			const text = formulas[key] as string;
			try {
				parsed = text.trim() === '' ? 'empty' : parseBases(text, read.room);
			} catch (e) {
				if (!(e instanceof FilterSyntaxError)) throw e;
				parsed = e;
			}
			read.parsed.set(key, parsed);
		}
		if (parsed instanceof FilterSyntaxError) return unsure(`the formula "${key}", which the server can't parse`);
		return parsed;
	}
}

/**
 * @description Evaluates a Bases expression for one file as Obsidian 1.15.1 does.
 * @param scope - what names mean: the file's entry, or a `map`/`filter`/`reduce` step inside it
 * @returns the value
 * @throws BasesError where Obsidian itself throws; FilterEvalError where the server can't be sure of its answer
 */
export function evaluateBases(e: BasesExpr, scope: Scope, ev: Evaluation): BValue {
	// Down what stands to the left, and back up it: a row of any length (`a || b || c`) is one step down.
	const row: BasesExpr[] = [];
	let first = e;
	for (;;) {
		// Every node is a step of work (work.ts): a loop in `map` or a formula read again is charged each time.
		charge(1);
		if (first.k === 'call' && first.name === 'if') checkIf(first);
		const left = leftOf(first);
		if (!left) break;
		row.push(first);
		first = left;
	}
	let value = start(first, scope, ev);
	for (let above = row.pop(); above; above = row.pop()) value = follow(above, value, scope, ev);
	return value;
}

/** An expression that has nothing to its left. */
function start(e: BasesExpr, scope: Scope, ev: Evaluation): BValue {
	const value = (x: BasesExpr) => evaluateBases(x, scope, ev);
	switch (e.k) {
		case 'lit':
			return plainValue(e.v);
		case 'regex':
			reading(e.pattern.length);
			// (Shared by every file: no function here leaves anything in it, nor goes by what another left.)
			return new RegexValue(e.ready ?? readPattern(e.pattern, e.flags), patternShape(e.pattern, e.flags));
		case 'list':
			return new ListValue(e.items.map(value));
		case 'ident':
			return scope.identifier(e.name);
		case 'call':
			return call(e, null, scope, ev);
		case 'not': {
			const v = value(e.e);
			return v === NULL ? NULL : bool(!v.isTruthy());
		}
		case 'neg': {
			const v = value(e.e);
			if (v === NULL) return NULL;
			return v instanceof NumberValue ? new NumberValue(-v.data) : obsidianThrows('only a number can be negated');
		}
	}
	throw new Error('an expression with nothing to its left was expected');
}

/** An operator, a `.name`, an `[index]` or a method, what stands to its left worked out. */
function follow(e: BasesExpr, left: BValue, scope: Scope, ev: Evaluation): BValue {
	switch (e.k) {
		case 'member':
			if (left === NULL) return NULL;
			return left.field(e.name) ?? obsidianThrows(`no field "${e.name}" on a ${(left.constructor as typeof BValue).typeName}`);
		case 'index':
			return index(left, () => evaluateBases(e.index, scope, ev));
		case 'call':
			return call(e, left, scope, ev);
		case 'bin':
			return binary(e.op, left, () => evaluateBases(e.b, scope, ev), ev.env);
	}
	throw new Error('an expression with something to its left was expected');
}

/**
 * `x[i]`: a list's item (a negative index counts from the end, once), an object's key, a text's character, or
 * any value's field by name.
 */
function index(target: BValue, indexValue: () => BValue): BValue {
	if (target === NULL) return NULL;
	const i = indexValue();
	if (i === NULL) return NULL;
	if (target instanceof ListValue) {
		if (!(i instanceof NumberValue)) obsidianThrows('a list index must be a number');
		return target.ordered().get(i.data < 0 ? i.data + target.length() : i.data);
	}
	if (target instanceof ObjectValue) {
		if (!(i instanceof TextValue)) obsidianThrows('an object key must be text');
		return target.getInsensitive(i.raw());
	}
	if (target instanceof TextValue) {
		if (!(i instanceof NumberValue)) obsidianThrows('a text index must be a number');
		return new TextValue(target.raw().charAt(i.data));
	}
	if (i instanceof TextValue) return target.field(i.text()) ?? obsidianThrows(`no field "${i.text()}"`);
	return obsidianThrows('nothing to index');
}

/** A step of `map`, `filter` or `reduce`: its own names (`value`, `index`, `acc`, `key`, as written), then the outer ones. */
class StepScope implements Scope {
	constructor(
		private readonly outer: Scope,
		private readonly names: Record<string, BValue>
	) {}
	identifier(name: string): BValue {
		return Object.hasOwn(this.names, name) ? this.names[name] : this.outer.identifier(name);
	}
}

/** The methods an unordered list (a file's links or tags) answers: order and repeats can't change them. */
const MEMBERSHIP = new Set(['isempty', 'contains', 'containsany', 'containsall', 'istruthy', 'istype']);

/** How many values `if` takes is looked at before any is worked out. */
function checkIf(e: Extract<BasesExpr, { k: 'call' }>): void {
	const values = e.args.length + (e.subject ? 1 : 0);
	if (values < 2 || values > 3) obsidianThrows('if() takes two or three arguments');
}

/** A function or method call, as Obsidian runs one (see functions.ts's KEY). `subject`: a method's, worked out; null for a function. */
function call(e: Extract<BasesExpr, { k: 'call' }>, subject: BValue | null, scope: Scope, ev: Evaluation): BValue {
	const value = (x: BasesExpr) => evaluateBases(x, scope, ev);

	// `if` only as written in lower case: its branches are worked out only when taken.
	if (e.name === 'if') {
		const [asked, then, otherwise] = subject ? [null, ...e.args] : e.args;
		if ((subject ?? value(asked!)).isTruthy()) return value(then!);
		return otherwise ? value(otherwise) : NULL;
	}

	let fn: BasesFunction | null;
	if (subject) {
		fn = findMethod(subject, e.name);
		if (!fn && subject === NULL) return NULL;
	} else fn = GLOBALS.get(e.name.toLowerCase()) ?? null;

	if (subject instanceof ListValue && !MEMBERSHIP.has(e.name.toLowerCase())) subject.ordered();
	if (subject instanceof ListValue && (e.name === 'map' || e.name === 'filter' || e.name === 'reduce')) return listStep(e.name, subject, e.args, scope, ev);
	if (subject instanceof ObjectValue && (e.name === 'map' || e.name === 'filter')) return objectStep(e.name, subject, e.args, scope, ev);
	// A plugin may have added it to Obsidian (see functions.ts).
	if (!fn) return unsure(`${e.name}()`);
	return callFunction(fn, e.name, subject, e.args, value, ev.env);
}

/** What a step of `map`, `filter` or `reduce` costs beyond its expression (work.ts): its names, made afresh. */
const STEP = 2;

/** `list.map(…)`, `filter(…)` and `reduce(…, initial)`: the argument worked out per item, `value` and `index` named. */
function listStep(name: string, list: ListValue, args: BasesExpr[], scope: Scope, ev: Evaluation): BValue {
	const expected = name === 'reduce' ? 2 : 1;
	if (args.length !== expected) obsidianThrows(`${name}() takes ${expected} argument${expected > 1 ? 's' : ''}`);
	if (name === 'reduce') {
		let acc = evaluateBases(args[1], scope, ev);
		for (let i = 0; i < list.length(); i++) {
			charge(STEP);
			acc = evaluateBases(args[0], new StepScope(scope, { index: new NumberValue(i), value: list.get(i), acc }), ev);
		}
		return acc;
	}
	const out: BValue[] = [];
	for (let i = 0; i < list.length(); i++) {
		charge(STEP);
		const item = list.get(i);
		const result = evaluateBases(args[0], new StepScope(scope, { index: new NumberValue(i), value: item }), ev);
		if (name === 'map') out.push(result);
		else if (result.isTruthy()) out.push(item);
	}
	return new ListValue(out);
}

/** `object.map(…)` (a list) and `object.filter(…)` (an object): the argument worked out per key, `key` and `value` named. */
function objectStep(name: string, object: ObjectValue, args: BasesExpr[], scope: Scope, ev: Evaluation): BValue {
	if (args.length !== 1) obsidianThrows(`${name}() takes 1 argument`);
	const kept: Record<string, BValue> = {};
	const mapped: BValue[] = [];
	for (const key of object.keys()) {
		charge(STEP);
		const item = object.get(key);
		const result = evaluateBases(args[0], new StepScope(scope, { key: new TextValue(key), value: item }), ev);
		if (name === 'map') mapped.push(result);
		else if (result.isTruthy()) kept[key] = item;
	}
	return name === 'map' ? new ListValue(mapped) : new ObjectValue(kept);
}

/**
 * Checks a call's arguments against its parameters, then runs it, as Obsidian does: arguments in order, each
 * worked out only once the ones before it passed; null where one is required stops the call with null; a
 * value of another type, too many or too few arguments throw.
 */
function callFunction(fn: BasesFunction, name: string, subject: BValue | null, args: BasesExpr[], value: (x: BasesExpr) => BValue, env: BasesEnv): BValue {
	const params = fn.params;
	// Binding the arguments: a step each (work.ts).
	charge(args.length + 1);
	const bound: (BValue | null)[] = [];
	let at = 0;
	const bind = (v: BValue): boolean => {
		if (at === params.length) {
			if (!params[params.length - 1]?.variadic) obsidianThrows(`too many arguments to ${name}()`);
			at--;
		}
		const param = params[at];
		if (param.optional && v === NULL) bound.push(null);
		else if (param.types.some((accepts) => accepts(v))) bound.push(v);
		else if (v === NULL) return false;
		else obsidianThrows(`${name}() can't take a ${(v.constructor as typeof BValue).typeName} there`);
		at++;
		return true;
	};
	if (subject && !bind(subject)) return NULL;
	for (const arg of args) if (!bind(value(arg))) return NULL;
	for (let i = at; i < params.length; i++) if (!params[i].optional && !params[i].variadic) obsidianThrows(`not enough arguments to ${name}()`);
	return fn.apply(env, bound);
}

/**
 * A binary operator as Obsidian works it out: `&&`/`||` give yes/no and stop early; `==`/`!=` are its loose
 * equality; comparisons with null are null; then arithmetic.
 */
function binary(op: BasesOp, a: BValue, right: () => BValue, env: BasesEnv): BValue {
	if (op === '&&') return bool(a.isTruthy() && right().isTruthy());
	if (op === '||') return bool(a.isTruthy() || right().isTruthy());
	const b = right();
	if (op === '==' || op === '!=') return bool(looseEquals(a, b) === (op === '=='));
	if (op === '<' || op === '>' || op === '<=' || op === '>=') return compare(op, a, b, env);
	return arithmetic(op, a, b, env);
}

/**
 * `<`, `>`, `<=`, `>=`: null on either side is null; a date compares by its instant (text on the right that is a
 * date counting as one), a duration by its length from now (likewise), a number as itself, anything else as its
 * text, and then JavaScript's own comparison of the two.
 */
function compare(op: string, a: BValue, b: BValue, env: BasesEnv): BValue {
	if (a === NULL || b === NULL) return NULL;
	let right = b;
	let x: number | string;
	if (a instanceof DateValue) {
		x = a.instant;
		if (b instanceof TextValue) {
			const parsed = parseDateText(b.raw(), env.offsetAt);
			if (parsed) right = new DateValue(parsed.instant, parsed.time, env);
		}
	} else if (a instanceof DurationValue) {
		x = a.ms();
		if (b instanceof TextValue) right = parseDurationValue(b.raw(), env) ?? b;
	} else x = a instanceof NumberValue ? a.data : a.text();
	const y = right instanceof DateValue ? right.instant : right instanceof DurationValue ? right.ms() : right instanceof NumberValue ? right.data : right.text();
	// JavaScript's own comparison, mixed kinds included (`"10" > 9`), as Obsidian's code does it.
	return bool(op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y);
}

/**
 * `+ - * / %` in Obsidian's order: numbers; a date and a duration (or text that is one); a duration scaled or
 * two added; two lists joined; text joined with anything (null as nothing); a date less a date; then null on
 * either side is null, and anything else throws.
 */
function arithmetic(op: BasesOp, a: BValue, b: BValue, env: BasesEnv): BValue {
	if (a instanceof NumberValue && b instanceof NumberValue) {
		switch (op) {
			case '+':
				return new NumberValue(a.data + b.data);
			case '-':
				return new NumberValue(a.data - b.data);
			case '*':
				return new NumberValue(a.data * b.data);
			case '/':
				return new NumberValue(a.data / b.data);
			default:
				return new NumberValue(a.data % b.data);
		}
	}
	let right = b;
	if (a instanceof DateValue && b instanceof TextValue) right = parseDurationValue(b.raw(), env) ?? b;
	if (a instanceof DateValue && right instanceof DurationValue) {
		if (op !== '+' && op !== '-') obsidianThrows('only + and - work on a date');
		return right.addTo(a, op === '-' ? -1 : 1);
	}
	if (a instanceof DurationValue && right instanceof NumberValue && (op === '*' || op === '/')) {
		const k = op === '*' ? right.data : 1 / right.data;
		const p = a.parts;
		return new DurationValue({ years: p.years * k, months: p.months * k, days: p.days * k, hours: p.hours * k, minutes: p.minutes * k, seconds: p.seconds * k, milliseconds: p.milliseconds * k }, env);
	}
	if (a instanceof DurationValue && right instanceof DurationValue && (op === '+' || op === '-')) {
		const s = op === '+' ? 1 : -1;
		const p = a.parts;
		const q = right.parts;
		return new DurationValue(
			{ years: p.years + s * q.years, months: p.months + s * q.months, days: p.days + s * q.days, hours: p.hours + s * q.hours, minutes: p.minutes + s * q.minutes, seconds: p.seconds + s * q.seconds, milliseconds: p.milliseconds + s * q.milliseconds },
			env
		);
	}
	if (a instanceof ListValue && right instanceof ListValue && op === '+') {
		// Copied, then made into a list (which refuses one too long).
		charge(a.length() + right.length());
		return new ListValue([...a.data, ...right.data]);
	}
	if (op === '+' && (a instanceof TextValue || right instanceof TextValue)) {
		const x = a === NULL ? '' : a.text();
		const y = right === NULL ? '' : right.text();
		building(x.length + y.length);
		return new TextValue(x + y);
	}
	if (op === '-' && a instanceof DateValue && right instanceof DateValue) return DurationValue.fromMs(a.instant - right.instant, env);
	if (a === NULL || right === NULL) return NULL;
	return obsidianThrows(`${op} can't join a ${(a.constructor as typeof BValue).typeName} and a ${(right.constructor as typeof BValue).typeName}`);
}
