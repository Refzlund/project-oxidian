import { DEEPEST, nestedTooDeep } from './nesting';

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

export class FilterSyntaxError extends Error {}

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

/** What is said of an expression nested too deep, in either grammar. */
export const TOO_DEEP = 'an expression nested too deep';

const PRECEDENCE: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '>': 4, '<': 4, '>=': 4, '<=': 4, '+': 5, '-': 5 };

/**
 * Parses an expression.
 * @throws FilterSyntaxError for text this language doesn't read, or an expression nested too deep (nesting.ts)
 */
export function parseExpr(src: string): Expr {
	const tokens = lex(src);
	let pos = 0;
	// The operands being read, one inside the other: every bracket and every `!` or `-` holds one.
	let depth = 0;
	const peek = () => tokens[pos];
	const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
	const expect = (v: string) => {
		if (!isOp(v)) throw new FilterSyntaxError(`expected "${v}"`);
		pos++;
	};

	const args = (): Expr[] => {
		expect('(');
		const list: Expr[] = [];
		if (!isOp(')')) {
			do list.push(binary(0));
			while (isOp(',') && ++pos);
		}
		expect(')');
		return list;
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
		if (tok.t === 'op' && tok.v === '[') {
			const items: Expr[] = [];
			if (!isOp(']')) {
				do items.push(binary(0));
				while (isOp(',') && ++pos);
			}
			expect(']');
			return { k: 'list', items };
		}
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
		if (++depth > DEEPEST) throw new FilterSyntaxError(TOO_DEEP);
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
			const right = binary(PRECEDENCE[tok.v] + 1);
			left = { k: 'bin', op: tok.v as BinOp, a: left, b: right };
		}
	};

	const e = binary(0);
	if (pos !== tokens.length) throw new FilterSyntaxError('unexpected text after the expression');
	// A row of operators or methods (`a || b || c`) is read without going down, but makes a tree as deep as it's long.
	if (nestedTooDeep(e)) throw new FilterSyntaxError(TOO_DEEP);
	return e;
}

/** Every name, function and method an expression uses, for checking what a rule may refer to. */
export function walk(e: Expr, visit: (e: Expr) => void): void {
	visit(e);
	switch (e.k) {
		case 'list':
			e.items.forEach((x) => walk(x, visit));
			break;
		case 'call':
			e.args.forEach((x) => walk(x, visit));
			break;
		case 'method':
			walk(e.target, visit);
			e.args.forEach((x) => walk(x, visit));
			break;
		case 'not':
			walk(e.e, visit);
			break;
		case 'bin':
			walk(e.a, visit);
			walk(e.b, visit);
			break;
	}
}
