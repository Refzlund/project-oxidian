import type { FileFacts } from '@oxidian/protocol';
import { evaluate, truthy } from './evaluate';
import { walk, type Expr } from './expr';
import type { FilterAst } from './index';

/*
	──────────────────────────────
	   What a rule says of a file that isn't there yet
	──────────────────────────────
	Whether a new file made in a folder would match a rule, for telling whether a file is kept from someone who would see
	the next one beside it. A new file has no properties, tags or links yet, and nobody knows its name.

	→ KEY: what goes by more than the folder and the content (a name, a type, a part of the path as text) is "can't be told",
	  both `yes` and `no`. A caller that must be safe takes only an answer that is one of them.
*/

/** Where a file is made: in a folder itself, or anywhere below one but not in `without`. '' is the whole vault. */
export type Place = { in: string } | { under: string; without: readonly string[] };

/** What a filter may say of the files of a place; both when it depends on the file, or can't be told. */
export interface MaySay {
	yes: boolean;
	no: boolean;
}

const YES: MaySay = { yes: true, no: false };
const NO: MaySay = { yes: false, no: true };
const EITHER: MaySay = { yes: true, no: true };

const NEW_FILE: FileFacts = { properties: {}, tags: [], links: [], embeds: [], hasCode: false };
/** What of `file` is its content alone, and so known of a new one. */
const CONTENT_FIELDS = new Set(['tags', 'links', 'embeds', 'properties']);
const CONTENT_METHODS = new Set(['hasTag', 'hasProperty']);

const all = (says: MaySay[]): MaySay => ({ yes: says.every((s) => s.yes), no: says.some((s) => s.no) });
const any = (says: MaySay[]): MaySay => ({ yes: says.some((s) => s.yes), no: says.every((s) => s.no) });
const not = (say: MaySay): MaySay => ({ yes: say.no, no: say.yes });

/**
 * @description What a rule's filter may say of new files at a place.
 * @param content - what is in them: nothing yet, or anything, so that only what goes by the folder can be told
 * @example ofNewFiles(ast of '!file.inFolder("Shared")', { in: 'Work' }) // { yes: true, no: false }
 */
export function ofNewFiles(ast: FilterAst, place: Place, content: 'none' | 'any' = 'none'): MaySay {
	const each = (items: FilterAst[]) => items.map((item) => ofNewFiles(item, place, content));
	if ('and' in ast) return all(each(ast.and));
	if ('or' in ast) return any(each(ast.or));
	if ('not' in ast) return not(any(each(ast.not)));
	return 'expr' in ast ? ofExpr(ast.expr, place, content) : EITHER;
}

function ofExpr(e: Expr, place: Place, content: 'none' | 'any'): MaySay {
	// Down a row of `&&` and `||`, and back up it (as evaluate.ts does).
	const row: Extract<Expr, { k: 'bin' }>[] = [];
	let first = e;
	for (; first.k === 'bin' && (first.op === '&&' || first.op === '||'); first = first.a) row.push(first);
	let says = ofPart(first, place, content);
	for (let above = row.pop(); above; above = row.pop()) says = (above.op === '&&' ? all : any)([says, ofExpr(above.b, place, content)]);
	return says;
}

/** What an expression that is no `&&` or `||` may say. */
function ofPart(e: Expr, place: Place, content: 'none' | 'any'): MaySay {
	if (e.k === 'not') return not(ofExpr(e.e, place, content));
	if (e.k === 'method' && e.name === 'inFolder' && e.target.k === 'name' && e.target.path.join() === 'file' && e.args.every((arg) => arg.k === 'lit'))
		return any(e.args.map((arg) => (arg.k === 'lit' && typeof arg.v === 'string' ? inFolder(arg.v, place) : NO)));
	const folder = folderAsText(e, place);
	if (folder) return folder;
	if (content === 'any' ? e.k !== 'lit' : !byContent(e)) return EITHER;
	try {
		return truthy(evaluate(e, { path: '', facts: NEW_FILE }, {})) ? YES : NO;
	} catch {
		// RECOVER: what can't be worked out can't be told.
		return EITHER;
	}
}

/** What says a folder as text: `file.folder == "Shared"` (or `!=`), and `file.path.startsWith("Shared/")`; null for anything else. */
function folderAsText(e: Expr, place: Place): MaySay | null {
	const isField = (x: Expr, field: string) => x.k === 'name' && x.path.length === 2 && x.path[0] === 'file' && x.path[1].toLowerCase() === field;
	const text = (x: Expr | undefined) => (x?.k === 'lit' && typeof x.v === 'string' ? x.v : null);
	if (e.k === 'method' && e.name === 'startsWith' && isField(e.target, 'path')) {
		const path = text(e.args[0]);
		return path?.endsWith('/') ? inFolder(path, place) : null;
	}
	if (e.k !== 'bin' || (e.op !== '==' && e.op !== '!=')) return null;
	const folder = isField(e.a, 'folder') ? text(e.b) : isField(e.b, 'folder') ? text(e.a) : null;
	if (folder === null) return null;
	const is = isFolder(folder, place);
	return e.op === '==' ? is : not(is);
}

/** `file.folder == folder`, which unlike the rest goes by letter case: spelled otherwise, a new file there may be of either. */
function isFolder(folder: string, place: Place): MaySay {
	const [wanted, at] = [start(folder), start('in' in place ? place.in : place.under)];
	if ('in' in place) return folder === place.in ? YES : wanted === at ? EITHER : NO;
	return !wanted.startsWith(at) || place.without.some((out) => wanted.startsWith(start(out))) ? NO : EITHER;
}

/** Whether an expression looks at nothing but a file's content. */
function byContent(e: Expr): boolean {
	const asked = new Set<Expr>();
	let only = true;
	walk(e, (x) => {
		if (x.k === 'method' && CONTENT_METHODS.has(x.name)) asked.add(x.target);
		if (x.k !== 'name' || asked.has(x)) return;
		if (x.path[0] === 'this' || (x.path[0] === 'file' && !CONTENT_FIELDS.has(x.path[1]?.toLowerCase() ?? ''))) only = false;
	});
	return only;
}

/** `file.inFolder(folder)`, spelled as the evaluator compares it: in any letter case, a slash at its end or not. */
function inFolder(folder: string, place: Place): MaySay {
	if (folder === '') return YES;
	const wanted = folder.toLowerCase().replace(/\/$/, '') + '/';
	const at = start('in' in place ? place.in : place.under);
	if (at.startsWith(wanted)) return YES;
	if ('in' in place || !wanted.startsWith(at)) return NO;
	return place.without.some((out) => wanted.startsWith(start(out))) ? NO : EITHER;
}

/** What the path of everything in a folder starts with. */
const start = (folder: string): string => (folder === '' ? '' : folder.toLowerCase().replace(/\/$/, '') + '/');
