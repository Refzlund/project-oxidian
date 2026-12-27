import { canvasFacts } from './canvas';
import { Acc, MdRun, result } from './markdown';
import { SHOWS_ANY } from './shows';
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

/**
 * A copy of a state to read on from. One stored before frontmatter was read as YAML (`v` 1) is the same but for an
 * open frontmatter, which it held as parsed lines rather than text: with one open, or about to open, it can't go on,
 * and reads as too large (failing closed until the note is read again from its start).
 */
function resumable(start: ParserState): ParserState {
	const st = structuredClone(start);
	if ((st.v as number) !== 1) return st;
	st.v = 2;
	if (st.fm || st.probe) {
		st.fm = null;
		st.probe = null;
		st.failed ??= 'frontmatter';
	}
	return st;
}

/**
 * @description A reader of one file's facts, fed in pieces. Notes are read as Obsidian reads them; canvases as JSON;
 *   other files have none (a `.js` file holds code).
 * @param path - the file's path: its extension says how to read it
 * @param start - where a previous reader of the text before this one ended (its `endState`); START for a whole file
 */
export function createFactsReader(path: string, start: ParserState = START): FactsReader {
	const st = resumable(start);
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
					const acc = new Acc();
					acc.shows.add(SHOWS_ANY);
					return { facts: result(st, acc), endState: structuredClone(st) };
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
