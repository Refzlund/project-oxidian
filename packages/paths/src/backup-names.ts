import { foldPath } from './agent-path';

/*
	What programs call the backups, swap files and locks that they leave beside a file. The words of that file are in them, whatever their
	ending says, so they go to nobody that the file itself doesn't go to (left-closed.ts in the server, may-be.ts on a device).
*/

/** Before the whole name: marks alone (`~$a.xlsx`, `#a.md#`), or a word for it (`backup-a.md`, `.~lock.a.xlsx#`, `Backup of a.md`). Not other words: `Work plan.md` is a file of its own beside `plan.md`. */
const BEFORE = /^(?:[.~#$%@!&+=_-]+|[.~#_]*(?:backup|bak|old|tmp|temp|autosave|lock|copy)(?:[._-]| (?:of|von|af) ))$/i;
/** After a name that has no ending, only what says so itself: `a.md` is no backup of `a`. */
const AFTER_PLAIN = /^(?:[~#]|[._-](?:bak|backup|old|orig|save|swp|tmp)(?![\p{L}\p{N}]))/iu;
/** In place of a name's ending (`a.bak` beside `a.md`); Office says whose it is before the name. */
const INSTEAD = /^(?:(?:.+ (?:of|von|af) )(.+)\.(?:wbk|xlk)|(.+)\.(?:bak|backup|old|orig|wbk|xlk)\d*)$/i;
/** Between a name and its ending: `a.old.md`, `a_bak.md` or `a (backup).md` beside `a.md`, and `a.old 2.md`, as a second one is called. */
const BETWEEN = /^(.+?)(?:[._-](?:bak|backup|old|orig)| ?\((?:bak|backup|old|orig)\))(?: ?\d+)?(\.[^.]+)$/i;
const ENDING = /[^.]\.[\p{L}\p{N}]+$/u;
/** So much is looked at of what is before a name. */
const BEFORE_MOST = 24;

/**
 * @description The files whose backup a file may be, by its own name.
 * @param name - without its folder
 * @returns `names`: whole names that it has with something before or after; `stem`: one without its ending, that it has with another
 */
export function backedUp(name: string): { names: string[]; stem: string | null } {
	const names = new Set<string>();
	const starts = [0];
	for (let i = 1; i < Math.min(name.length, BEFORE_MOST); i++) if (BEFORE.test(name.slice(0, i))) starts.push(i);
	const ends = [...name.matchAll(/[^\p{L}\p{N}]/gu)].map(({ index }) => index);
	for (const start of starts) {
		for (const end of [...ends, name.length]) {
			const other = name.slice(start, end);
			const isWhole = ENDING.test(other) || (end < name.length && AFTER_PLAIN.test(name.slice(end)));
			if (other && other !== name && isWhole) names.add(other);
		}
	}
	const [, first, ending] = BETWEEN.exec(name) ?? [];
	if (first) names.add(first + ending);
	const [, office, plain] = INSTEAD.exec(name) ?? [];
	return { names: [...names], stem: office ?? plain ?? null };
}

/** Whether a file is called as a backup of another one is, in the same folder. (Both without it.) */
export function isBackupOf(name: string, of: string): boolean {
	const { names, stem } = backedUp(name);
	const other = foldPath(of);
	return names.some((whole) => foldPath(whole) === other) || (stem !== null && foldPath(stem) === stemOf(other) && backedUp(of).stem === null);
}

/** Whether a note is one that Oxidian keeps beside a PDF, with what was marked in it (`a.pdf.annotations.md`, and its parts). */
export const isCompanion = (path: string): boolean => /\.pdf\.annotations(?: \d+-\d+)?\.md$/i.test(path);

/** A name without its ending. */
export const stemOf = (name: string): string => name.replace(/(?<=[^.])\.[^.]*$/, '');
