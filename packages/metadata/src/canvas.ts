import { Acc, MdRun, result } from './markdown';
import { SHOWS_ANY } from './shows';
import { newState, type FileFacts, type ParseError, type ParserState, type Result } from './state';

const UNKNOWN: Result<FileFacts, ParseError> = { ok: false, error: { error: 'unknown', message: 'canvas is not valid JSON', shows: [SHOWS_ANY] } };

/** Facts of a whole `.canvas` file: file nodes are embeds, text nodes are read as Markdown, and a group may show a picture behind it. */
export function canvasFacts(text: string): Result<FileFacts, ParseError> {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return UNKNOWN;
	}
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return UNKNOWN;
	const acc = new Acc();
	const nodes = (doc as { nodes?: unknown }).nodes;
	if (nodes !== undefined && !Array.isArray(nodes)) return UNKNOWN;
	let failed: ParserState | undefined;
	for (const node of nodes ?? []) {
		if (!node || typeof node !== 'object') continue;
		const n = node as { type?: unknown; file?: unknown; text?: unknown; background?: unknown };
		if (typeof n.background === 'string') acc.shows.inDoubt.add(n.background.trim());
		if (n.type === 'file' && typeof n.file === 'string' && n.file.trim()) acc.embeds.add(n.file.trim());
		else if (n.type === 'text' && typeof n.text === 'string') {
			const st = newState();
			st.start = false;
			const run = new MdRun(st, acc);
			run.push(n.text);
			run.finish(true);
			if (st.failed) failed ??= st;
		}
	}
	return result(failed ?? newState(), acc);
}
