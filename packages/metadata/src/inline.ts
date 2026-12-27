import { externalScheme, isTagChar, isWs, LIMIT, resolveTarget, validTag, type InlineState } from './state';

/** Where the inline reader sends what it finds. */
export interface Out {
	tag(t: string): void;
	link(t: string): void;
	embed(t: string): void;
	/** An image that isn't among the embeds, as the note's facts have always been read (`InlineState.img`). */
	maybe(t: string): void;
	/** A partial token grew past LIMIT. */
	overflow(): void;
	/** Inline code or maths opened: start the reading where it never closes, at `c`. */
	fork(alt: InlineState, c: string): void;
	/** The inline code or maths closed: drop the other reading. */
	close(): void;
	/** The inline maths cannot close: take the other reading. */
	adopt(): void;
}

/** Read one character (a code point; line breaks are `\n`). */
export function step(s: InlineState, c: string, o: Out): void {
	switch (s.m) {
		case 'text':
			return text(s, c, o);
		case 'tag':
			return tag(s, c, o);
		case 'wiki':
			return wiki(s, c, o);
		case 'dest':
			return dest(s, c, o);
		case 'code':
			return code(s, c, o);
		case 'math':
			return math(s, c, o);
		case 'mathBlock':
			if (s.dollar) {
				s.dollar = false;
				if (c === '$') {
					s.m = 'text';
					s.ws = false;
					return;
				}
			}
			if (c === '$') s.dollar = true;
			return;
		case 'comment':
			if (s.pct) {
				s.pct = false;
				if (c === '%') {
					s.m = 'text';
					s.ws = false;
					return;
				}
			}
			if (c === '%') s.pct = true;
			return;
		case 'html':
			if (c === '-') {
				s.lt = Math.min(s.lt + 1, 2);
				return;
			}
			if (c === '>' && s.lt >= 2) {
				s.lt = 0;
				s.m = 'text';
				s.ws = false;
				return;
			}
			s.lt = 0;
			return;
	}
}

function text(s: InlineState, c: string, o: Out): void {
	if (s.esc) {
		s.esc = false;
		if (c !== '\n') {
			s.ws = false;
			return;
		}
	}
	if (s.ticks > 0) {
		if (c === '`') {
			s.ticks++;
			return;
		}
		const n = s.ticks;
		s.ticks = 0;
		openCode(s, n, c, o);
		return;
	}
	if (s.pct) {
		s.pct = false;
		if (c === '%') {
			s.m = 'comment';
			return;
		}
		s.ws = false;
	}
	if (s.dollar) {
		s.dollar = false;
		if (c === '$') {
			s.m = 'mathBlock';
			return;
		}
		if (!isWs(c)) {
			openMath(s, c, o);
			return;
		}
		s.ws = false;
	}
	if (s.lt > 0) {
		const was = s.lt;
		s.lt = 0;
		if (c === '!--'[was - 1]) {
			if (was === 3) s.m = 'html';
			else s.lt = was + 1;
			return;
		}
		s.ws = false;
		if (was === 2) s.bang = true;
	}
	if (s.bang) {
		s.bang = false;
		if (c === '[') {
			s.br = 2;
			return;
		}
		s.ws = false;
	}
	if (s.br > 0) {
		const kind = s.br;
		s.br = 0;
		if (c === '[') {
			resetLink(s);
			s.m = 'wiki';
			s.embed = kind === 2;
			return;
		}
		s.md = kind;
		if (kind === 2 || s.img) s.img = (s.img ?? 0) + 1;
		s.ws = false;
	}
	if (s.rb) {
		s.rb = false;
		const endsImage = s.img === 1;
		if (endsImage) delete s.img;
		else if (s.img) s.img--;
		if (c === '(' && (s.md > 0 || endsImage)) {
			resetLink(s);
			s.m = 'dest';
			s.embed = s.md === 2;
			if (endsImage && s.md !== 2) s.missed = true;
			s.md = 0;
			return;
		}
		s.md = 0;
		s.ws = false;
	}
	switch (c) {
		case '\n':
			s.md = 0;
			s.ws = true;
			return;
		case '\\':
			s.esc = true;
			s.ws = false;
			return;
		case '`':
			s.ticks = 1;
			return;
		case '%':
			s.pct = true;
			return;
		case '$':
			if (s.noMath) break;
			s.dollar = true;
			return;
		case '<':
			s.lt = 1;
			return;
		case '!':
			s.bang = true;
			return;
		case '[':
			s.br = 1;
			return;
		case ']':
			s.rb = true;
			return;
		case '#':
			if (s.ws) {
				s.m = 'tag';
				s.buf = '';
				return;
			}
			break;
	}
	s.ws = isWs(c);
}

function openCode(s: InlineState, n: number, c: string, o: Out): void {
	const alt = s.noAlt ? null : { ...s, ws: false, noAlt: true, noMath: true };
	s.m = 'code';
	s.codeLen = n;
	s.ticks = 0;
	if (alt) o.fork(alt, c);
	code(s, c, o);
}

function code(s: InlineState, c: string, o: Out): void {
	if (c === '`') {
		s.ticks++;
		return;
	}
	if (s.ticks > 0) {
		const n = s.ticks;
		s.ticks = 0;
		if (n === s.codeLen) {
			s.m = 'text';
			s.codeLen = 0;
			s.ws = false;
			o.close();
			text(s, c, o);
		}
	}
}

function openMath(s: InlineState, c: string, o: Out): void {
	const alt = { ...s, ws: false, noAlt: true, noMath: true };
	s.m = 'math';
	s.mws = false;
	o.fork(alt, c);
	math(s, c, o);
}

function math(s: InlineState, c: string, o: Out): void {
	if (s.dollar) {
		s.dollar = false;
		if (!(c >= '0' && c <= '9')) {
			s.m = 'text';
			s.ws = false;
			o.close();
			text(s, c, o);
			return;
		}
	}
	if (c === '\n') {
		o.adopt();
		return;
	}
	if (c === '$' && !s.mws) {
		s.dollar = true;
		return;
	}
	s.mws = isWs(c);
}

function tag(s: InlineState, c: string, o: Out): void {
	if (isTagChar(c)) {
		if (s.buf.length >= LIMIT) {
			o.overflow();
			s.buf = '';
			s.m = 'text';
			s.ws = false;
			return;
		}
		s.buf += c;
		return;
	}
	if (validTag(s.buf)) o.tag(s.buf);
	s.buf = '';
	s.m = 'text';
	s.ws = false;
	text(s, c, o);
}

function resetLink(s: InlineState): void {
	s.buf = '';
	s.ext = false;
	s.part = 0;
	s.embed = false;
	s.depth = 0;
	s.rb = false;
	if (s.missed) delete s.missed;
}

function addBuf(s: InlineState, c: string, o: Out): void {
	if (c === ':' && externalScheme(s.buf)) {
		s.ext = true;
		s.buf = '';
		return;
	}
	if (s.buf.length >= LIMIT) {
		o.overflow();
		s.ext = true;
		s.buf = '';
		return;
	}
	s.buf += c;
}

function emit(s: InlineState, t: string | null, o: Out): void {
	if (t === null) return;
	if (s.missed) o.maybe(t);
	else if (s.embed) o.embed(t);
	else o.link(t);
}

function wikiChar(s: InlineState, c: string, o: Out): void {
	if (s.part > 0 || s.ext) return;
	if (c === '|' || c === '#') {
		s.part = 1;
		// In a table a pipe is written `\|`.
		if (c === '|' && s.buf.endsWith('\\')) s.buf = s.buf.slice(0, -1);
		return;
	}
	addBuf(s, c, o);
}

function wiki(s: InlineState, c: string, o: Out): void {
	if (s.rb) {
		s.rb = false;
		if (c === ']') {
			if (!s.ext) emit(s, resolveTarget(s.buf.trim(), false), o);
			resetLink(s);
			s.m = 'text';
			s.ws = false;
			return;
		}
		wikiChar(s, ']', o);
	}
	if (c === '\n') {
		resetLink(s);
		s.m = 'text';
		text(s, c, o);
		return;
	}
	if (c === ']') {
		s.rb = true;
		return;
	}
	wikiChar(s, c, o);
}

function dest(s: InlineState, c: string, o: Out): void {
	if (c === '\n') {
		resetLink(s);
		s.m = 'text';
		text(s, c, o);
		return;
	}
	if (c === '(') s.depth++;
	else if (c === ')') {
		if (s.depth === 0) {
			if (!s.ext) {
				let t = s.buf.trim().replace(/\s+("[^"]*"|'[^']*')$/, '');
				if (t.startsWith('<') && t.endsWith('>')) t = t.slice(1, -1);
				emit(s, resolveTarget(t, true), o);
				// (Its title may stand in brackets.)
				const title = s.embed && t.endsWith(')') ? t.lastIndexOf(' (') : -1;
				if (title > 0) o.maybe(resolveTarget(t.slice(0, title), true) ?? '');
			}
			resetLink(s);
			s.m = 'text';
			s.ws = false;
			return;
		}
		s.depth--;
	}
	if (s.ext) return;
	if (s.buf === '' && isWs(c)) return;
	addBuf(s, c, o);
}
