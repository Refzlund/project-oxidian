import { DEEPEST } from './nesting';

/**
 * The expression language of Bases filters, the subset Oxidian understands:
 * literals ("text", 'text', 12, true, false, null, [lists]), names (`status`, `note.status`, `note["Start Date"]`,
 * `file.name`, `this.file`), method calls (`file.hasTag("a")`, `tags.contains("x")`), function calls
 * (`today()`, `now()`, `date("2026-01-01")`), `!`, `&&`, `||`, comparisons and `+`/`-` (dates and durations).
 */
export type Expr =
	| { k: 'lit'; v: string | number | boolean | null }
	| { k: 'list'; items: Expr[] }
	| { k: 'name'; path: string[] }
	| { k: 'call'; fn: string; args: Expr[] }
	| { k: 'method'; target: Expr; name: string; args: Expr[] }
	| { k: 'not'; e: Expr }
	| { k: 'bin'; op: BinOp; a: Expr; b: Expr };

export type BinOp = '&&' | '||' | '==' | '!=' | '>' | '<' | '>=' | '<=' | '+' | '-';

type Token = { t: 'str'; v: string } | { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

/** Why an expression can't be read. */
export class FilterSyntaxError extends Error {}
/** That more in it stands inside something else than is read, in either grammar. */
export class NestedTooDeep extends FilterSyntaxError {
	constructor() {
		super("This filter can't be read: it has too many brackets, lists or functions inside one another.");
	}
}

function lex(src: string): Token[] {
	const out: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === '"' || c === "'") {
			let s = '';
			i++;
			while (i < src.length && src[i] !== c) {
				if (src[i] === '\\' && i + 1 < src.length) i++;
				s += src[i++];
			}
			if (src[i] !== c) throw new FilterSyntaxError('unterminated string');
			i++;
			out.push({ t: 'str', v: s });
			continue;
		}
		if (/[0-9]/.test(c)) {
			const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!;
			out.push({ t: 'num', v: Number(m[0]) });
			i += m[0].length;
			continue;
		}
		if (/[A-Za-z_$]/.test(c)) {
			const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i))!;
			out.push({ t: 'id', v: m[0] });
			i += m[0].length;
			continue;
		}
		const two = src.slice(i, i + 2);
		if (['&&', '||', '==', '!=', '>=', '<='].includes(two)) {
			out.push({ t: 'op', v: two });
			i += 2;
			continue;
		}
		if ('!<>+-().,[]'.includes(c)) {
			out.push({ t: 'op', v: c });
			i++;
			continue;
		}
		throw new FilterSyntaxError(`unexpected "${c}"`);
	}
	return out;
}

const PRECEDENCE: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '>': 4, '<': 4, '>=': 4, '<=': 4, '+': 5, '-': 5 };

/**
 * Parses an expression.
 * @throws FilterSyntaxError for text this language doesn't read, `NestedTooDeep` among them (nesting.ts)
 */
export function parseExpr(src: string): Expr {
	const tokens = lex(src);
	let pos = 0;
	// How far down what's being read is: an operand, what stands right of an operator, and a list's or call's items are each
	// a step. What stands left of one isn't, so a row (`a || b || c`, `x.lower().lower()`) is as deep as its deepest part.
	let depth = 0;
	const down = () => {
		if (++depth > DEEPEST) throw new NestedTooDeep();
	};
	const peek = () => tokens[pos];
	const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
	const expect = (v: string) => {
		if (!isOp(v)) throw new FilterSyntaxError(`expected "${v}"`);
		pos++;
	};

	const items = (close: string): Expr[] => {
		const list: Expr[] = [];
		down();
		if (!isOp(close)) {
			do list.push(binary(0));
			while (isOp(',') && ++pos);
		}
		depth--;
		expect(close);
		return list;
	};

	const args = (): Expr[] => {
		expect('(');
		return items(')');
	};

	const primary = (): Expr => {
		const tok = tokens[pos++];
		if (!tok) throw new FilterSyntaxError('unexpected end');
		if (tok.t === 'str' || tok.t === 'num') return { k: 'lit', v: tok.v };
		if (tok.t === 'op' && tok.v === '(') {
			const e = binary(0);
			expect(')');
			return e;
		}
		if (tok.t === 'op' && tok.v === '[') return { k: 'list', items: items(']') };
		if (tok.t === 'op' && tok.v === '!') return { k: 'not', e: operand() };
		if (tok.t === 'op' && tok.v === '-') {
			const e = operand();
			return { k: 'bin', op: '-', a: { k: 'lit', v: 0 }, b: e };
		}
		if (tok.t === 'id') {
			if (tok.v === 'true' || tok.v === 'false') return { k: 'lit', v: tok.v === 'true' };
			if (tok.v === 'null') return { k: 'lit', v: null };
			if (isOp('(')) return { k: 'call', fn: tok.v, args: args() };
			return { k: 'name', path: [tok.v] };
		}
		throw new FilterSyntaxError(`unexpected "${tok.v}"`);
	};

	const postfix = (e: Expr): Expr => {
		for (;;) {
			if (isOp('.')) {
				pos++;
				const id = tokens[pos++];
				if (id?.t !== 'id') throw new FilterSyntaxError('expected a name after "."');
				if (isOp('(')) e = { k: 'method', target: e, name: id.v, args: args() };
				else if (e.k === 'name') e.path.push(id.v);
				else e = { k: 'method', target: e, name: id.v, args: [] };
			} else if (isOp('[') && e.k === 'name') {
				pos++;
				const key = tokens[pos++];
				if (key?.t !== 'str') throw new FilterSyntaxError('expected a quoted name in [ ]');
				expect(']');
				e.path.push(key.v);
			} else return e;
		}
	};

	const operand = (): Expr => {
		down();
		const e = postfix(primary());
		depth--;
		return e;
	};

	const binary = (min: number): Expr => {
		let left = operand();
		for (;;) {
			const tok = peek();
			if (tok?.t !== 'op' || !(tok.v in PRECEDENCE) || PRECEDENCE[tok.v] < min) return left;
			pos++;
			down();
			const right = binary(PRECEDENCE[tok.v] + 1);
			depth--;
			left = { k: 'bin', op: tok.v as BinOp, a: left, b: right };
		}
	};

	const e = binary(0);
	if (pos !== tokens.length) throw new FilterSyntaxError('unexpected text after the expression');
	return e;
}

/** What stands to the left in an expression (`a` of `a || b`, `x` of `x.lower()`), and so goes on without end in a row; null for one without. */
export const leftOf = (e: Expr): Expr | null => (e.k === 'bin' ? e.a : e.k === 'method' ? e.target : null);

/** What else an expression is made of, left to right. */
const rest = (e: Expr): readonly Expr[] => (e.k === 'bin' ? [e.b] : e.k === 'method' || e.k === 'call' ? e.args : e.k === 'list' ? e.items : e.k === 'not' ? [e.e] : []);

/** Every name, function and method an expression uses, each before what it's made of: for checking what a rule may refer to. */
export const walk = (e: Expr, visit: (e: Expr) => void): void => visitAll(e, leftOf, rest, visit);

/**
 * Visits every node of a tree, parents before children and left to right, however deep it goes.
 * @param left - a node's first child, if any
 * @param others - its other children
 */
export function visitAll<T>(root: T, left: (node: T) => T | null, others: (node: T) => readonly T[], visit: (node: T) => void): void {
	const waiting = [root];
	for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
		visit(node);
		const after = others(node);
		for (let i = after.length - 1; i >= 0; i--) waiting.push(after[i]);
		const first = left(node);
		if (first) waiting.push(first);
	}
}
