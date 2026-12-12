import { parseLine, serializeLine } from './lines';

/*
	Rewriting links in comments after a file is renamed. Comment sections sit in an HTML comment that
	Obsidian's link index doesn't read, so Obsidian's own rename doesn't update them; the comments code does,
	with these pure functions. See Docs/Comments (design).md → Links in comments.

	→ A link keeps the form it was written in: a full path stays a full path, a bare file name stays a bare
	  name, `.md` left off stays left off, and headings, block references and aliases are kept.
	→ NOTE: a bare-name link is taken to mean the renamed file whenever the names match (Obsidian also
	  compares names case-insensitively). Without the vault's file list this can't tell two files with one
	  name apart; the caller only runs it on links that name the renamed file.
*/

/** A vault path's parts, for matching the forms a link can name it by. */
interface PathForms {
	/** The full path, `Projects/Old plan.md`. */
	full: string;
	/** The full path without `.md`; the same as `full` for other files, whose links keep the extension. */
	fullBare: string;
	/** The file name, `Old plan.md`. */
	name: string;
	/** The file name without `.md`. */
	nameBare: string;
}

/** The forms a link can name `path` by. */
function formsOf(path: string): PathForms {
	const bare = (p: string) => (p.toLowerCase().endsWith('.md') ? p.slice(0, -3) : p);
	const name = path.slice(path.lastIndexOf('/') + 1);
	return { full: path, fullBare: bare(path), name, nameBare: bare(name) };
}

/**
 * The target written the way `target` was, for the renamed file; null when `target` doesn't name it.
 * @param target - the link's file part, with no heading or alias
 */
function renamedTarget(target: string, before: PathForms, after: PathForms): string | null {
	const t = target.toLowerCase();
	const pairs: [keyof PathForms, boolean][] = [
		['full', true],
		['fullBare', true],
		['name', !target.includes('/')],
		['nameBare', !target.includes('/')]
	];
	for (const [form, allowed] of pairs) if (allowed && t === before[form].toLowerCase()) return after[form];
	return null;
}

// [[target#heading|alias]] and embeds; `\|` is the pipe Obsidian writes inside tables.
const wikilink = /\[\[([^\[\]|#^\\]*)([#^][^\[\]|\\]*)?((?:\\?\|)[^\[\]]*)?\]\]/g;
// [text](destination) and ![…](…): the destination in <angle brackets> or without spaces or parentheses.
const markdownLink = /(\]\()(<[^<>\n]*>|[^()\s<>]*)(\))/g;
const urlScheme = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Rewrites a Markdown destination naming the renamed file, keeping its heading and its form: in angle
 * brackets as written, otherwise percent-encoded. Unchanged when it names something else, is a URL, or
 * has a broken escape.
 */
function renamedDestination(destination: string, before: PathForms, after: PathForms): string {
	const angled = destination.startsWith('<');
	const inner = angled ? destination.slice(1, -1) : destination;
	if (urlScheme.test(inner)) return destination;

	const hash = inner.indexOf('#');
	const path = hash < 0 ? inner : inner.slice(0, hash);
	const rest = hash < 0 ? '' : inner.slice(hash);
	let decoded: string;
	try {
		decoded = decodeURI(path);
	} catch (error) {
		// A stray `%` in someone's link is theirs to keep: leave the link as written.
		if (error instanceof URIError) return destination;
		throw error;
	}

	const target = renamedTarget(decoded, before, after);
	if (target === null) return destination;
	return angled ? `<${target}${rest}>` : `${encodeURI(target)}${rest}`;
}

/**
 * Rewrites every wikilink and Markdown link in a message's text that names `oldPath` so it names `newPath`.
 * @param oldPath - the vault path before the rename, `Projects/Old plan.md`
 * @param newPath - the vault path after it
 */
export function rewriteLinksInText(text: string, oldPath: string, newPath: string): string {
	const before = formsOf(oldPath);
	const after = formsOf(newPath);
	return text
		.replace(wikilink, (whole, target: string, subpath = '', alias = '') => {
			const renamed = renamedTarget(target, before, after);
			return renamed === null ? whole : `[[${renamed}${subpath}${alias}]]`;
		})
		.replace(markdownLink, (_whole, open: string, destination: string, close: string) => open + renamedDestination(destination, before, after) + close);
}

/**
 * Rewrites the links in one comments-section line (a message's text) after a rename.
 * @param lineText - the line as stored in the section
 * @returns the line to write back; the same string when nothing changed or it isn't a message line
 */
export function rewriteLinks(lineText: string, oldPath: string, newPath: string): string {
	const line = parseLine(lineText);
	if (line?.type !== 'message') return lineText;
	const text = rewriteLinksInText(line.text, oldPath, newPath);
	return text === line.text ? lineText : serializeLine({ ...line, text });
}
