/*
	──────────────────────────────
	   Other names of a hidden folder
	──────────────────────────────
	A path is judged by its name, but a disk may open the same folder by another one: Windows gives `.obsidian` the short name
	`OBSIDI~1` too and parts folders with a backslash as well, and an old Mac disk leaves invisible characters out when it
	compares. A file synced as `OBSIDI~1/plugins/x/main.js`, or on a Linux computer as the one name
	`.obsidian\plugins\x\main.js`, would be an ordinary file to every rule here, and plugin code on the computer it lands on.

	→ KEY: only names that open Obsidian's settings folder, Oxidian's own, or a `.git` (whose hooks are programs), so ordinary
	  files that look alike (`notes~1.md`) sync as ever. What an agent may write is held to more (`agentPathProblem`).
*/

/** What a Mac's older disk format leaves out of a name as it compares: with one of these in it, a name opens another's file. */
const LEFT_OUT = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;
/**
 * What a path has that opens a folder whose name starts with a dot: a short name's `~`, a backslash, a stream's `:`, or a part
 * that starts with a dot. Every path of a vault is asked about, and hardly any has one.
 */
const MAY_OPEN = /[~\\:]|(?:^|\/)[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]*\./;

/** The folders at the top of a vault that no other name may open, besides the settings folder this vault uses. */
const GUARDED: readonly string[] = ['.obsidian', '.oxidian'];

/**
 * @description Whether some computer would open one of those folders by a path that isn't the folder's own name: by that,
 *   `classifyPath` knows it for what it is. Any spelling of `.git` counts, at any depth.
 * @param configDir - Obsidian's settings folder in this vault
 * @example opensHiddenFolder('OBSIDI~1/plugins/x/main.js', '.obsidian') // true
 * @example opensHiddenFolder('.obsidian/plugins/x/main.js', '.obsidian') // false
 */
export function opensHiddenFolder(path: string, configDir: string): boolean {
	// (A settings folder whose name has no dot could be opened by a space at its end alone.)
	const dotless = !!configDir && !configDir.startsWith('.');
	if (!dotless && !MAY_OPEN.test(path)) return false;
	const parts = path.split(/[\\/]/).filter((part) => part !== '' && part !== '.');
	// Between slashes the server takes no `..` at all; after a backslash it's part of a name, until Windows reads it.
	if (parts.includes('..')) return true;
	const names = parts.map(opened);
	if (names.some((name) => name.toLowerCase() === '.git' || isShortNameOf(name, '.git'))) return true;
	const [first = ''] = names;
	const itself = path.split('/', 1)[0] === first;
	return [configDir, ...GUARDED].some((folder) => (!itself && first.toLowerCase() === folder.toLowerCase()) || isShortNameOf(first, folder));
}

/**
 * The name a disk looks for: without what it leaves out, and, as Windows does, without a stream's name
 * (`folder::$INDEX_ALLOCATION`) or the dots and spaces at its end.
 */
const opened = (part: string): string => part.replace(LEFT_OUT, '').split(':', 1)[0].replace(/[. ]+$/, '');

/**
 * Whether Windows could have given `folder` this short name: up to six of its first letters without dots and spaces, `~` and a
 * number, or, when several start alike, its first two letters and four hexadecimal digits before that. With an extension only
 * as the folder's own name has one: `GIT~1.MD` is a file's.
 */
function isShortNameOf(name: string, folder: string): boolean {
	const m = /^([^.~]{1,6})~([1-9]\d{0,5})(\.[^.]{0,3})?$/.exec(name.toUpperCase());
	if (!m) return false;
	const [, start, number, extension] = m;
	const parts = folder.replace(/^\.+/, '').replaceAll(' ', '').split('.');
	if (extension && !(parts.length > 1 && like(extension.slice(1), parts[parts.length - 1].slice(0, 3).toUpperCase()))) return false;
	const letters = (parts.length > 1 ? parts.slice(0, -1) : parts).join('').toUpperCase();
	return like(start, letters.slice(0, 7 - number.length)) || (/^..[0-9A-F]{4}$/.test(start) && like(start.slice(0, 2), letters.slice(0, 2)));
}

/** Whether two names are the same, any letter Windows writes its own way in a short name (`Å`, `+`) taken as equal. */
const like = (short: string, letters: string): boolean => short.length === letters.length && [...letters].every((letter, i) => !/[A-Z0-9_-]/.test(letter) || letter === short[i]);
