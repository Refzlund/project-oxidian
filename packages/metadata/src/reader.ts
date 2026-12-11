import { canvasFacts } from './canvas';
import { Acc, MdRun, result } from './markdown';
import { CANVAS_MAX, START, type FileFacts, type ParseError, type ParserState, type Result } from './state';

export interface FactsReader {
	/** Read the next piece of the text; pieces may be cut anywhere. */
	push(text: string): void;
	/**
	 * Stop reading. `facts` are what this reader found; `endState` continues the text in another
	 * reader. By default the text may continue (a partial tag or link at the end is held in
	 * `endState`, not reported). Pass `final = true` at the end of the file: partial tokens are
	 * reported and unterminated frontmatter fails.
	 */
	end(final?: boolean): { facts: Result<FileFacts, ParseError>; endState: ParserState };
}

type Kind = 'md' | 'canvas' | 'js' | 'other';

function kindOf(path: string): Kind {
	const m = /\.([^./\\]+)$/.exec(path.toLowerCase());
	const ext = m ? m[1] : '';
	if (ext === 'md') return 'md';
	if (ext === 'canvas') return 'canvas';
	if (ext === 'js') return 'js';
	return 'other';
}

const EMPTY = (hasCode: boolean): Result<FileFacts, ParseError> => ({
	ok: true,
	value: { properties: {}, tags: [], links: [], embeds: [], hasCode },
});

export function createFactsReader(path: string, start: ParserState = START): FactsReader {
	const st: ParserState = structuredClone(start);
	const kind = kindOf(path);
	if (kind === 'md') {
		const acc = new Acc();
		const run = new MdRun(st, acc);
		return {
			push: (text) => run.push(text),
			end: (final = false) => {
				run.finish(final);
				return { facts: result(st, acc), endState: structuredClone(st) };
			},
		};
	}
	if (kind === 'canvas') {
		let parts: string[] = st.canvas ? [st.canvas] : [];
		let size = st.canvas?.length ?? 0;
		return {
			push: (text) => {
				if (st.failed) return;
				size += text.length;
				if (size > CANVAS_MAX) {
					st.failed = 'unknown';
					parts = [];
					return;
				}
				parts.push(text);
			},
			end: (final = false) => {
				if (st.failed) {
					st.canvas = null;
					return { facts: result(st, new Acc()), endState: structuredClone(st) };
				}
				const text = parts.join('');
				st.canvas = text;
				st.start = st.start && text === '';
				let facts = canvasFacts(text);
				// A piece that is not yet whole JSON holds no facts; the rest of the file follows.
				if (!facts.ok && !final) facts = EMPTY(false);
				return { facts, endState: structuredClone(st) };
			},
		};
	}
	return {
		push: () => {},
		end: () => ({ facts: st.failed ? result(st, new Acc()) : EMPTY(kind === 'js'), endState: structuredClone(st) }),
	};
}

/** Facts of a whole file. */
export function readFacts(path: string, text: string): Result<FileFacts, ParseError> {
	const r = createFactsReader(path);
	r.push(text);
	return r.end(true).facts;
}
