import { extensionOf, foldPath, isBackupOf, stemOf } from '@oxidian/paths';
import type { FileId, SharingEntry } from '@oxidian/protocol';
import { isCopy, madeFrom, saidBy, type Said } from './copied-text';
import { nameOf } from './missed-moves';

/*
	──────────────────────────────
	   Copies that others see
	──────────────────────────────
	Of a person's own files, those that look like backups or copies of ones they marked, and that others see. They are looked for once, for
	their person to say what is to be done with them.

	→ KEY: by the name and by what is in it, both. It's better to miss one than to name a file that is none: nothing else says that it's a guess.
*/

/** A size smaller than this says nothing of what is in it, in bytes. */
const SAYS_FROM = 32;
/** A name with fewer letters than this is in too many others. */
const NAME_LEAST = 4;
/** So many are named at most, and so many open files of a folder are read for what all of them say. */
const NAMED_MOST = 50;
const COMMON_MOST = 20;
/** After so many names Obsidian has its turn. */
const TURN = 50_000;

/** What this device has of a file. */
export interface Here {
	path: string;
	hash: string;
	size: number;
}

export interface OpenCopiesPorts {
	/** What the person sees, with who else sees it. */
	entries: readonly SharingEntry[];
	/** Those that aren't named any more, whatever they are. */
	left: readonly FileId[];
	/** Null: it isn't on this device, or not whole. */
	here(fileId: FileId): Here | null;
	hasText(path: string): boolean;
	/** Null: it's too large, or can't be read. */
	textOf(path: string): Promise<string | null>;
	/** Its first bytes. */
	headOf(path: string): Promise<string | null>;
}

export interface OpenCopiesFound {
	/** By their paths, fifty at most (`NAMED_MOST`). */
	copies: { fileId: FileId; path: string }[];
	/** There are more than these. */
	isMore: boolean;
}

/** Those of a person's own files that somebody sees who doesn't see the marked one that they're a copy or a backup of. */
export async function openCopies(ports: OpenCopiesPorts): Promise<OpenCopiesFound> {
	const files = ports.entries.flatMap((entry) => {
		const here = entry.mine ? ports.here(entry.fileId) : null;
		return here ? [{ ...here, fileId: entry.fileId, entry, name: foldPath(nameOf(here.path)), folder: folderOf(here.path) }] : [];
	});
	type File = (typeof files)[number];
	const isMarked = ({ entry, fileId }: File) => entry.mine!.settings.some(({ kind, target }) => kind === 'file' && target === fileId);
	const marked = files.filter(isMarked);
	const open = files.filter((file) => !isMarked(file) && seenBy(file.entry).length);
	if (!marked.length || !open.length) return { copies: [], isMore: false };
	const left = new Set(ports.left);

	const byName = new Map<File, File[]>();
	let turn = 0;
	for (const of of marked) {
		const seeIt = new Set(seenBy(of.entry));
		const goesWith = calledAs(of);
		for (const file of open) if (goesWith(file) && seenBy(file.entry).some((person) => !seeIt.has(person))) byName.set(file, [...(byName.get(file) ?? []), of]);
		if ((turn += open.length) < TURN) continue;
		turn = 0;
		await pause();
	}

	const namedAs = (of: File) => [...byName].flatMap(([file, those]) => (those.includes(of) ? [file] : []));

	const read = new Map<string, Promise<Said | null>>();
	const said = (path: string) => {
		const known = read.get(path) ?? ports.textOf(path).then((text) => (text?.trim() ? saidBy(text) : null));
		read.set(path, known);
		return known;
	};
	/** What other files say that lie with one, and that go with no marked one by their names. */
	const commonBeside = async ({ folder, name, path }: File) => {
		const beside = open.filter((other) => other.path !== path && other.folder === folder && extensionOf(other.name) === extensionOf(name) && !byName.has(other)).slice(0, COMMON_MOST);
		const parts = new Set<string>();
		for (const other of beside) for (const part of (await said(other.path))?.parts ?? []) parts.add(part);
		return parts;
	};
	const saidOf = async (some: readonly File[]) => (await Promise.all(some.slice(0, NAMED_MOST).map(({ path }) => (ports.hasText(path) ? said(path) : null)))).flatMap((one) => one ?? []);
	const isIn = async (file: File, of: File): Promise<boolean> => {
		if (file.size < SAYS_FROM && of.size < SAYS_FROM) return false;
		if (file.hash === of.hash) return true;
		// (A workbook that differs: its name says it, where it lies beside the other one.)
		if (!ports.hasText(of.path)) return file.folder === of.folder && isBackupOf(file.name, of.name) && isSameStart(await ports.headOf(file.path), await ports.headOf(of.path));
		const [is, was] = [await said(file.path), await said(of.path)];
		if (!is || !was || !isCopy(was, is)) return false;
		// (Those that go with the same one by their names, too: `Team Meeting.md` and `Meeting in May.md` may both be made as `Meeting.md` was.)
		const others = await saidOf([...new Set([of, ...namedAs(of).filter((other) => other !== file), ...marked])]);
		return isCopy(was, is, new Set([...(await commonBeside(file)), ...madeFrom(is, others)]));
	};

	const found: File[] = [];
	for (const [file, those] of byName) {
		if (left.has(file.fileId)) continue;
		for (const of of those) {
			if (!(await isIn(file, of))) continue;
			found.push(file);
			break;
		}
		if (found.length > NAMED_MOST) break;
		await pause();
	}
	const copies = found.slice(0, NAMED_MOST).map(({ fileId, path }) => ({ fileId, path }));
	return { copies: copies.sort((a, b) => (a.path < b.path ? -1 : 1)), isMore: found.length > NAMED_MOST };
}

/** Who else sees a file. */
const seenBy = ({ mine }: SharingEntry): string[] => mine!.access.flatMap(({ person, level }) => (level === 'hidden' ? [] : [person]));
const folderOf = (path: string): string => foldPath(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
const isSameStart = (a: string | null, b: string | null): boolean => !!a && a === b;
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Whether a file's name goes with that of another one: as its backup's, as the same in another folder, or with its words as whole ones in it. */
function calledAs(of: { name: string; folder: string }): (file: { name: string; folder: string }) => boolean {
	const stem = stemOf(of.name);
	const isWord = (letter: string | undefined) => letter !== undefined && /[\p{L}\p{N}]/u.test(letter);
	const hasStem = (name: string) => {
		for (let at = name.indexOf(stem); at >= 0; at = name.indexOf(stem, at + 1)) if (!isWord(name[at - 1]) && !isWord(name[at + stem.length])) return true;
		return false;
	};
	return ({ name, folder }) => (folder !== of.folder && name === of.name) || (stem.length >= NAME_LEAST && hasStem(name)) || (name.includes(stem) && isBackupOf(name, of.name));
}
