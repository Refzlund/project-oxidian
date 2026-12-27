import { FilterSyntaxError, TOO_DEEP, visitAll } from '../expr';
import { DEEPEST } from '../nesting';
import type { PatternRoom } from '../pattern-limits';
import { readPattern } from './regex';

/*
	──────────────────────────────
	   The Bases formula grammar
	──────────────────────────────
	Obsidian 1.15.1's own grammar for filter leaves and formulas, as its parser groups them (read from its Lezer
	tables): `||` below `&&` below `==`/`!=` below `<`/`>`/`<=`/`>=` below `+`/`-` below `*`/`/`/`%`, all left to
	right; `!` and `-` bind tighter than any of those and looser than `.name`, `[index]` and calls.

	→ KEY: this grammar is for lenient (Obsidian) reading only. Strict filters keep `parseExpr` (expr.ts), whose
	  smaller grammar stored sharing rules depend on.
	→ GOTCHA: `/` starts a regular expression where an operand is due (`x.split(/,\s?/)`) and divides after one
	  (`a / b`), as Obsidian's parser decides it.
	→ NOTE: anything this parser refuses is skipped by a lenient filter, never read as false: Obsidian reads a leaf
	  it can't parse as false, but the two parsers may disagree on what parses.
*/

/** A binary operator of the Bases grammar. */
export type BasesOp = '||' | '&&' | '==' | '!=' | '<' | '>' | '<=' | '>=' | '+' | '-' | '*' | '/' | '%';

/**
 * One node of a parsed Bases expression. `call`: a global function (`subject` null, `today()`) or a method of
 * `subject` (`x.contains(…)`); `member`: a field (`file.name`); `index`: a list item or key (`x[0]`, `x["a b"]`).
 */
export type BasesExpr =
	| { k: 'lit'; v: string | number | boolean | null }
	/** `ready`: made ready to run when it was read, which costs far more than running it. */
	| { k: 'regex'; pattern: string; flags: string; ready?: RegExp }
	| { k: 'list'; items: BasesExpr[] }
	| { k: 'ident'; name: string }
	| { k: 'member'; target: BasesExpr; name: string }
	| { k: 'index'; target: BasesExpr; index: BasesExpr }
	| { k: 'call'; name: string; subject: BasesExpr | null; args: BasesExpr[] }
	| { k: 'not'; e: BasesExpr }
	| { k: 'neg'; e: BasesExpr }
	| { k: 'bin'; op: BasesOp; a: BasesExpr; b: BasesExpr };

/** A token of the Bases grammar. `word`: `null`, `true` or `false`, which are never names. */
type Token =
	| { t: 'num'; v: number }
	| { t: 'str'; v: string }
	| { t: 'regex'; pattern: string; flags: string; ready: RegExp }
	| { t: 'id'; v: string }
	| { t: 'word'; v: null | boolean }
	| { t: 'op'; v: string };

const TWO_CHAR_OPS = ['&&', '||', '==', '!=', '<=', '>='];
const ONE_CHAR_OPS = '!<>+-*/%().,[]';

/** A character that may start a name: an ASCII letter, `_`, `$`, or anything from U+00A1 up (`æ`, `–`, `日`). */
const isNameStart = (c: string) => /[A-Za-z_$]/.test(c) || c.codePointAt(0)! >= 0xa1;
const isNameChar = (c: string) => isNameStart(c) || /[0-9]/.test(c);

/** Whether a token ends an operand, so a `/` after it divides rather than starts a regular expression. */
const endsOperand = (tok: Token | undefined) =>
	!!tok && (tok.t !== 'op' || tok.v === ')' || tok.v === ']');

/**
 * Splits an expression into tokens.
 * @throws FilterSyntaxError for text that is no token of the grammar
 */
function lex(src: string, room?: PatternRoom): Token[] {
	const out: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i];
		// Only these four: Obsidian refuses a no-break space or form feed between tokens, and reads U+3000 or
		// U+2028 as part of a name.
		if (/[ \t\n\r]/.test(c)) {
			i++;
			continue;
		}

		if (c === '"' || c === "'") {
			const end = stringEnd(src, i);
			out.push({ t: 'str', v: decodeString(src.slice(i, end)) });
			i = end;
			continue;
		}

		const number = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)/.exec(src.slice(i));
		if (number) {
			out.push({ t: 'num', v: parseFloat(number[0]) });
			i += number[0].length;
			continue;
		}

		if (c === '/' && !endsOperand(out[out.length - 1])) {
			const { end, ...regex } = regexToken(src, i, room);
			out.push({ t: 'regex', ...regex });
			i = end;
			continue;
		}

		if (isNameStart(String.fromCodePoint(src.codePointAt(i)!))) {
			let name = '';
			while (i < src.length) {
				const ch = String.fromCodePoint(src.codePointAt(i)!);
				if (!isNameChar(ch)) break;
				name += ch;
				i += ch.length;
			}
			out.push(name === 'null' ? { t: 'word', v: null } : name === 'true' || name === 'false' ? { t: 'word', v: name === 'true' } : { t: 'id', v: name });
			continue;
		}

		const two = src.slice(i, i + 2);
		if (TWO_CHAR_OPS.includes(two)) {
			out.push({ t: 'op', v: two });
			i += 2;
			continue;
		}
		if (ONE_CHAR_OPS.includes(c)) {
			out.push({ t: 'op', v: c });
			i++;
			continue;
		}
		throw new FilterSyntaxError(`unexpected "${c}"`);
	}
	return out;
}

/**
 * Where a quoted string starting at `start` ends (just past its closing quote); a backslash takes the next
 * character into the string.
 * @throws FilterSyntaxError for a string with no closing quote
 */
function stringEnd(src: string, start: number): number {
	const quote = src[start];
	let i = start + 1;
	while (i < src.length && src[i] !== quote) i += src[i] === '\\' ? 2 : 1;
	if (i >= src.length) throw new FilterSyntaxError('unterminated string');
	return i + 1;
}

/**
 * A string token's text as Obsidian reads it: a double-quoted one as JSON, a single-quoted one as JSON once
 * `\'` is a quote and a bare `"` is escaped.
 * @throws FilterSyntaxError where JSON refuses it (an unknown escape such as `\d`, a raw tab or line break),
 *   which Obsidian reads as an unparseable leaf
 */
function decodeString(token: string): string {
	let json = token;
	if (token[0] === "'") {
		const body = token
			.slice(1, -1)
			.replace(/\\'/g, "'")
			.split('\\"')
			.map((part) => part.replace(/"/g, '\\"'))
			.join('\\"');
		json = `"${body}"`;
	}
	try {
		return JSON.parse(json) as string;
	} catch {
		// PROPAGATE as a refusal to parse: the leaf is skipped (see the NOTE above), the one way it may go.
		throw new FilterSyntaxError(`a string Obsidian can't read: ${token}`);
	}
}

/**
 * A regular expression literal at `start`: `/`, at least one character (a `\` escapes the next, `[…]` may hold
 * a `/`), `/`, then flag letters.
 * @throws FilterSyntaxError for an unterminated literal, or one that can't be read (`readPattern`)
 */
function regexToken(src: string, start: number, room?: PatternRoom): { pattern: string; flags: string; ready: RegExp; end: number } {
	let i = start + 1;
	let inClass = false;
	while (i < src.length && (inClass || src[i] !== '/')) {
		if (src[i] === '\n') break;
		if (src[i] === '\\') i++;
		else if (src[i] === '[') inClass = true;
		else if (src[i] === ']') inClass = false;
		i++;
	}
	if (i >= src.length || src[i] !== '/' || i === start + 1) throw new FilterSyntaxError('unterminated regular expression');
	const pattern = src.slice(start + 1, i);
	const flags = /^[dgimsuyv]*/.exec(src.slice(i + 1))![0];
	return { pattern, flags, ready: readPattern(pattern, flags, room), end: i + 1 + flags.length };
}

/** Binding strength of each binary operator; higher binds tighter. */
const LEVEL: Record<string, number> = {
	'||': 1,
	'&&': 2,
	'==': 3,
	'!=': 3,
	'<': 4,
	'>': 4,
	'<=': 4,
	'>=': 4,
	'+': 5,
	'-': 5,
	'*': 6,
	'/': 6,
	'%': 6
};

/**
 * @description Parses a filter leaf or formula in Obsidian 1.15.1's Bases grammar (see the section above).
 * @param src - the expression's text
 * @param room - what the regular expressions of the filter or base it's part of may still take
 * @returns its tree
 * @throws FilterSyntaxError for text this grammar doesn't read, including calls on anything but a name or a
 *   `.name` (`f(1)(2)`, which Obsidian refuses too), and for an expression nested too deep (nesting.ts)
 * @example parseBases('For != link("Malte Arthur Refslund", "Arthur")')
 */
export function parseBases(src: string, room?: PatternRoom): BasesExpr {
	const tokens = lex(src, room);
	let pos = 0;
	// How far down what's being read is, counted as parseExpr does (expr.ts).
	let depth = 0;
	const down = () => {
		if (++depth > DEEPEST) throw new FilterSyntaxError(TOO_DEEP);
	};
	const peek = () => tokens[pos];
	const isOp = (v: string) => peek()?.t === 'op' && (peek() as { v: string }).v === v;
	const expect = (v: string) => {
		if (!isOp(v)) throw new FilterSyntaxError(`expected "${v}"`);
		pos++;
	};

	const list = (close: string): BasesExpr[] => {
		const items: BasesExpr[] = [];
		down();
		if (!isOp(close)) {
			do items.push(binary(0));
			while (isOp(',') && ++pos);
		}
		depth--;
		return items;
	};

	const primary = (): BasesExpr => {
		const tok = tokens[pos++];
		if (!tok) throw new FilterSyntaxError('unexpected end');
		if (tok.t === 'num' || tok.t === 'str' || tok.t === 'word') return { k: 'lit', v: tok.v };
		if (tok.t === 'regex') return { k: 'regex', pattern: tok.pattern, flags: tok.flags, ready: tok.ready };
		if (tok.t === 'id') return { k: 'ident', name: tok.v };
		if (tok.v === '(') {
			const e = binary(0);
			expect(')');
			return e;
		}
		if (tok.v === '[') {
			const items = list(']');
			expect(']');
			return { k: 'list', items };
		}
		throw new FilterSyntaxError(`unexpected "${tok.v}"`);
	};

	const postfix = (e: BasesExpr): BasesExpr => {
		for (;;) {
			if (isOp('.')) {
				pos++;
				const name = tokens[pos++];
				if (name?.t !== 'id') throw new FilterSyntaxError('expected a name after "."');
				e = { k: 'member', target: e, name: name.v };
			} else if (isOp('[')) {
				pos++;
				down();
				const index = binary(0);
				depth--;
				expect(']');
				e = { k: 'index', target: e, index };
			} else if (isOp('(')) {
				pos++;
				const args = list(')');
				expect(')');
				if (e.k === 'ident') e = { k: 'call', name: e.name, subject: null, args };
				else if (e.k === 'member') e = { k: 'call', name: e.name, subject: e.target, args };
				else throw new FilterSyntaxError('only a name or a .name can be called');
			} else return e;
		}
	};

	const prefixed = (): BasesExpr => {
		if (isOp('!')) {
			pos++;
			return { k: 'not', e: unary() };
		}
		if (isOp('-')) {
			pos++;
			return { k: 'neg', e: unary() };
		}
		return postfix(primary());
	};

	const unary = (): BasesExpr => {
		down();
		const e = prefixed();
		depth--;
		return e;
	};

	const binary = (min: number): BasesExpr => {
		let left = unary();
		for (;;) {
			const tok = peek();
			if (tok?.t !== 'op' || !(tok.v in LEVEL) || LEVEL[tok.v] < min) return left;
			pos++;
			down();
			const right = binary(LEVEL[tok.v] + 1);
			depth--;
			left = { k: 'bin', op: tok.v as BasesOp, a: left, b: right };
		}
	};

	const e = binary(0);
	if (pos !== tokens.length) throw new FilterSyntaxError('unexpected text after the expression');
	return e;
}

/** What stands to the left in an expression, as expr.ts's: what an operator, a `.name`, an `[index]` or a method follows. */
export function leftOf(e: BasesExpr): BasesExpr | null {
	switch (e.k) {
		case 'bin':
			return e.a;
		case 'member':
		case 'index':
			return e.target;
		case 'call':
			return e.subject;
	}
	return null;
}

/** What else an expression is made of, left to right. */
function rest(e: BasesExpr): readonly BasesExpr[] {
	switch (e.k) {
		case 'bin':
			return [e.b];
		case 'index':
			return [e.index];
		case 'call':
			return e.args;
		case 'list':
			return e.items;
		case 'not':
		case 'neg':
			return [e.e];
	}
	return [];
}

/** Visits every node of a Bases expression, parents before children. */
export const walkBases = (e: BasesExpr, visit: (e: BasesExpr) => void): void => visitAll(e, leftOf, rest, visit);
