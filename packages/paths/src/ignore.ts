/*
	──────────────────────────────
	        Ignore files
	──────────────────────────────
	`.oxidianignore`, in the folder an agent's machine syncs, says what stays on that machine, written as a `.gitignore` is
	(https://git-scm.com/docs/gitignore): one pattern a line, the last one that matches decides, `!` takes a file back in,
	`/` at the start or inside ties a pattern to the folder the file is in, `/` at the end means folders only, `*`, `?` and
	`[…]` stay inside a name and `**` crosses folders. As with Git, nothing inside an ignored folder can be taken back in.

	→ KEY: matched name by name, without building a regular expression: a line in the file can't make a check slow.
*/

/** One line of an ignore file. */
export interface IgnoreRule {
	/** The line as written, for saying which one left a file out. */
	line: string;
	/** `!`: files it matches are synced after all. */
	negated: boolean;
	/** Ends in `/`: folders only (and with them everything inside). */
	foldersOnly: boolean;
	/** The pattern's parts between slashes. One that isn't tied to the top starts with `**`. */
	parts: string[];
}

/** Spaces at a line's end don't count, unless the last one is written `\ `. */
function withoutTrailingSpaces(line: string): string {
	let end = line.length;
	while (end > 0 && line[end - 1] === ' ' && !escaped(line, end - 1)) end--;
	return line.slice(0, end);
}

/** Whether the character at `at` has an odd number of `\` right before it. */
function escaped(line: string, at: number): boolean {
	let slashes = 0;
	while (line[at - 1 - slashes] === '\\') slashes++;
	return slashes % 2 === 1;
}

/**
 * @description Reads an ignore file.
 * @returns its rules in order; blank lines, comments (`#`) and patterns that name nothing (`/`) are left out
 * @example parseIgnore('*.log\n!keep.log\n/drafts/')
 */
export function parseIgnore(text: string): IgnoreRule[] {
	const rules: IgnoreRule[] = [];
	for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const line = withoutTrailingSpaces(raw);
		if (!line || line.startsWith('#')) continue;
		const negated = line.startsWith('!');
		let pattern = negated ? line.slice(1) : line;
		const foldersOnly = pattern.endsWith('/');
		pattern = pattern.replace(/\/+$/, '');
		const tied = pattern.includes('/');
		const parts = pattern.split('/').filter((part) => part !== '');
		if (!parts.length) continue;
		rules.push({ line, negated, foldersOnly, parts: tied ? parts : ['**', ...parts] });
	}
	return rules;
}

/** The names a `[…]` may hold, as `[[:space:]]`; a name that isn't one of these fits no character. */
const CLASSES: Record<string, RegExp> = {
	alnum: /[A-Za-z0-9]/,
	alpha: /[A-Za-z]/,
	blank: /[ \t]/,
	// eslint-disable-next-line no-control-regex
	cntrl: /[\u0000-\u001f\u007f]/,
	digit: /[0-9]/,
	graph: /[!-~]/,
	lower: /[a-z]/,
	print: /[ -~]/,
	punct: /[!-/:-@[-`{-~]/,
	space: /\s/,
	upper: /[A-Z]/,
	xdigit: /[A-Fa-f0-9]/
};
/** The `[:name:]` that starts at `at` in a `[…]`, or null when none does. */
const classAt = (pattern: string, at: number): { name: string; end: number } | null => {
	if (!pattern.startsWith('[:', at)) return null;
	const end = pattern.indexOf(':]', at + 2);
	return end < 0 ? null : { name: pattern.slice(at + 2, end), end: end + 2 };
};

/** Whether one character is in a `[…]` whose inside is `body` (`!` or `^` first: every other character). */
function inClass(char: string, body: string): boolean {
	const not = body[0] === '!' || body[0] === '^';
	let found = false;
	for (let i = not ? 1 : 0; i < body.length; i++) {
		const named = classAt(body, i);
		if (named) {
			if (Object.hasOwn(CLASSES, named.name) && CLASSES[named.name].test(char)) found = true;
			i = named.end - 1;
			continue;
		}
		if (body[i] === '\\' && i + 1 < body.length) i++;
		const low = body[i];
		if (body[i + 1] === '-' && i + 2 < body.length) {
			i += 2;
			if (body[i] === '\\' && i + 1 < body.length) i++;
			if (low <= char && char <= body[i]) found = true;
		} else if (low === char) found = true;
	}
	return found !== not;
}

/** Where a `[…]` that starts at `at` ends (its `]`), or -1 when it never does: the `[` is then an ordinary character. */
function classEnd(pattern: string, at: number): number {
	let i = at + 1;
	if (pattern[i] === '!' || pattern[i] === '^') i++;
	// A `]` right at the start is a member, not the end.
	if (pattern[i] === ']') i++;
	for (; i < pattern.length; i++) {
		const named = classAt(pattern, i);
		if (named) i = named.end - 1;
		else if (pattern[i] === '\\') i++;
		else if (pattern[i] === ']') return i;
	}
	return -1;
}

/** Whether one name (no slash) fits one part of a pattern. At most `name.length × pattern.length` steps. */
function nameFits(name: string, pattern: string): boolean {
	let n = 0;
	let p = 0;
	// Where the last `*` was, and how much of the name it has taken: on a mismatch it takes one character more.
	let star = -1;
	let taken = 0;
	while (n < name.length) {
		let next = -1;
		if (pattern[p] === '*') {
			star = p++;
			taken = n;
			continue;
		}
		if (pattern[p] === '?') next = p + 1;
		else if (pattern[p] === '[' && classEnd(pattern, p) > 0) {
			const end = classEnd(pattern, p);
			if (inClass(name[n], pattern.slice(p + 1, end))) next = end + 1;
		} else if (pattern[p] === '\\' && p + 1 < pattern.length) {
			if (pattern[p + 1] === name[n]) next = p + 2;
		} else if (p < pattern.length && pattern[p] === name[n]) next = p + 1;
		if (next >= 0) {
			p = next;
			n++;
		} else if (star >= 0) {
			p = star + 1;
			n = ++taken;
		} else return false;
	}
	while (pattern[p] === '*') p++;
	return p === pattern.length;
}

/** Whether a path's names fit a pattern's parts, `**` standing for any number of names (at the end: at least one). */
function partsFit(names: readonly string[], parts: readonly string[]): boolean {
	// Nearly every rule ends here, asked about each file and each folder it is in, again and again: its last part has to fit the last name.
	const last = parts[parts.length - 1];
	if (last !== '**') {
		if (!nameFits(names[names.length - 1], last)) return false;
		// A name alone, wherever it is (`*.log`, `node_modules/`).
		if (parts.length === 2 && parts[0] === '**') return true;
	}
	// `reach[n]`: the parts so far fit exactly the first n names.
	let reach = new Array<boolean>(names.length + 1).fill(false);
	reach[0] = true;
	for (const [i, part] of parts.entries()) {
		const next = new Array<boolean>(names.length + 1).fill(false);
		if (part === '**') {
			let open = false;
			for (let n = 0; n <= names.length; n++) {
				const before = reach[n];
				next[n] = open || (before && i < parts.length - 1);
				open ||= before;
			}
		} else for (let n = 0; n < names.length; n++) if (reach[n] && nameFits(names[n], part)) next[n + 1] = true;
		reach = next;
	}
	return reach[names.length];
}

/** The rule that decides one entry by itself (its folders not looked at), or null when none matches it. */
function decides(rules: readonly IgnoreRule[], names: readonly string[], folder: boolean): IgnoreRule | null {
	for (let i = rules.length - 1; i >= 0; i--) if ((folder || !rules[i].foldersOnly) && partsFit(names, rules[i].parts)) return rules[i];
	return null;
}

/**
 * @description Whether an ignore file's rules leave a path out: one of its folders is ignored, or it is itself.
 * @param path - inside the synced folder, parts joined by `/`
 * @param folder - the path is a folder (a pattern ending in `/` matches only those)
 * @returns the rule that left it out, or null when it syncs
 * @example ignoredBy(parseIgnore('build/'), 'site/build/index.html') // the rule `build/`
 */
export function ignoredBy(rules: readonly IgnoreRule[], path: string, folder = false): IgnoreRule | null {
	if (!rules.length) return null;
	const names = path.split('/');
	for (let depth = 1; depth <= names.length; depth++) {
		const rule = decides(rules, names.slice(0, depth), folder || depth < names.length);
		if (rule && !rule.negated) return rule;
	}
	return null;
}

/** Folders `remembered` keeps an answer for, at most; it begins again after that. */
const REMEMBERED_MAX = 20_000;

/**
 * @description `ignoredBy` for one set of rules that is asked about many paths, as a look through a folder does: what the rules say
 *   of a folder is found once, and not again for each file below it.
 * @param rules - never changed afterwards: other rules need another one of these
 * @returns the same answer as `ignoredBy(rules, path, folder)`, always
 */
export function remembered(rules: readonly IgnoreRule[]): (path: string, folder?: boolean) => IgnoreRule | null {
	const folders = new Map<string, IgnoreRule | null>();
	const above = (path: string): IgnoreRule | null => {
		const end = path.lastIndexOf('/');
		return end < 0 ? null : ofFolder(path.slice(0, end));
	};
	const itself = (path: string, folder: boolean): IgnoreRule | null => {
		const rule = decides(rules, path.split('/'), folder);
		return rule && !rule.negated ? rule : null;
	};
	const ofFolder = (path: string): IgnoreRule | null => {
		const known = folders.get(path);
		if (known !== undefined) return known;
		const rule = above(path) ?? itself(path, true);
		if (folders.size >= REMEMBERED_MAX) folders.clear();
		folders.set(path, rule);
		return rule;
	};
	return (path, folder = false) => (!rules.length ? null : folder ? ofFolder(path) : (above(path) ?? itself(path, false)));
}

/** The ignore file's name, at the top of the synced folder. It stays on its machine itself, as every hidden file does. */
export const IGNORE_FILE = '.oxidianignore';

/**
 * What an agent's machine never syncs, before its own `.oxidianignore` (whose `!` can take most of it back in): what
 * version control, package managers, editors and systems keep for themselves. Only names nobody gives a folder of notes:
 * `build` or `dist` is left out only beside a project's own files (the program looks at the disk for that).
 */
export const BUILT_IN_IGNORES: readonly IgnoreRule[] = parseIgnore(`
.git
.hg/
.svn/
.jj/
node_modules/
bower_components/
__pycache__/
*.py[co]
.venv/
.tox/
.mypy_cache/
.pytest_cache/
.ruff_cache/
.ipynb_checkpoints/
.cache/
.parcel-cache/
.turbo/
.next/
.nuxt/
.svelte-kit/
.gradle/
.terraform/
.idea/
.vscode/
.DS_Store
._*
Thumbs.db
desktop.ini
*.swp
*.swo
*~
.#*
~$*
*.crdownload
*.oxidian-part
${IGNORE_FILE}
`);
