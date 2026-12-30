/*
	──────────────────────────────
	   Moves the vault doesn't have yet
	──────────────────────────────
	An agent moved a file or a folder here, and the vault still has it where it was: the server refused the move or couldn't be
	reached, or a folder's move would take along files this machine doesn't have, and nobody said yes to that.

	→ KEY: from the moment a move is seen, the file's record is at its new path and stays with it. So it's never told as deleted
	  at the old path, nor made anew at the new one. Told that way it would lose its history, and a note out of a Private folder
	  would come back as a new file in an open one.
	→ KEY: nothing goes up meanwhile that the server would take for something else (`whyAt`): what changes in a moved file waits
	  with its move, and a new file at the old path isn't the one the vault has there.
	→ NOTE: agents' machines only. A person's device tells a refused move as a file gone and a new one, as ever.
*/
import { agentNameProblem, hiddenFromAgents } from '@oxidian/paths';
import { ERROR_MESSAGES, type Claim, type ErrorCode } from '@oxidian/protocol';
import { within } from './device-modes';
import type { LocalStore } from './ports';

/** Store keys: files moved here (`OwedMove`), and folders (`HeldFolderMove`), whose move the vault doesn't have yet. */
const FILES = 'owed-moves';
const FOLDERS = 'owed-folder-moves';

/** A file moved here. Where it is now is its record's to say. */
export interface OwedMove {
	fileId: string;
	/** Its path in the vault. */
	from: string;
	/** What the server answered to the move; null: nothing yet. */
	code: ErrorCode | null;
	/** The sentence that says why it hasn't moved there. Where the vault has it, and so what can be done, is said anew each time (`whyStillThere`). */
	why: string;
	/** Its place in the vault is where it can go back to, as it may not be where it is now; `copy`: it may only be read there. */
	back?: 'move' | 'copy';
	/** It goes by itself later; otherwise what to do is the agent's. */
	waits: boolean;
}

/** A folder moved here, with files in the vault that aren't on this machine: they go along only when that is allowed. */
export interface HeldFolderMove {
	/** Its path in the vault. */
	from: string;
	/** Its path here. */
	to: string;
	/** How many files in it aren't on this machine. */
	others: number;
}

/** As stored: `others` null until the server's list was had. */
type FolderMove = Omit<HeldFolderMove, 'others'> & { others: number | null };

const NOT_YET = 'Moved here; the vault doesn’t have the move yet.';

/** As older versions wrote it down: with its place by then, which others may have changed since. The next pass asks the server again. */
const WITH_PLACE = / In the vault it is still "/;

export class OwedMoves {
	private files = new Map<string, OwedMove>();
	private folders: FolderMove[] = [];

	constructor(private readonly store: LocalStore) {}

	async load(): Promise<void> {
		this.files = new Map(((await this.store.get<OwedMove[]>(FILES)) ?? []).map((m) => [m.fileId, WITH_PLACE.test(m.why) ? { ...m, why: NOT_YET } : m]));
		this.folders = (await this.store.get<FolderMove[]>(FOLDERS)) ?? [];
	}

	get empty(): boolean {
		return !this.files.size && !this.folders.length;
	}

	all(): OwedMove[] {
		return [...this.files.values()];
	}

	has(fileId: string | undefined): boolean {
		return fileId !== undefined && this.files.has(fileId);
	}

	/** The move of a file that the vault doesn't have yet. */
	of(fileId: string): OwedMove | undefined {
		return this.files.get(fileId);
	}

	/** Takes note of files about to be moved here, before their records are. One moved before keeps where the vault has it. */
	async add(files: readonly { fileId: string; path: string }[]): Promise<void> {
		for (const { fileId, path } of files) this.files.set(fileId, { fileId, from: this.files.get(fileId)?.from ?? path, code: null, why: NOT_YET, waits: true });
		await this.save();
	}

	/** What the server said to moves, or where it now has the files. */
	async update(changes: readonly (Partial<OwedMove> & { fileId: string })[]): Promise<void> {
		let any = false;
		for (const change of changes) {
			const move = this.files.get(change.fileId);
			if (!move || Object.entries(change).every(([key, value]) => move[key as keyof OwedMove] === value)) continue;
			this.files.set(change.fileId, { ...move, ...change });
			any = true;
		}
		if (any) await this.save();
	}

	/** Moves that are over: the vault has them, or the file is gone, or back where it was. */
	async settle(fileIds: readonly string[]): Promise<void> {
		let any = false;
		for (const id of fileIds) any = this.files.delete(id) || any;
		if (any) await this.save();
	}

	private save(): Promise<void> {
		return this.store.set(FILES, [...this.files.values()]);
	}

	// ── Folders ──

	/** The folders whose move is held, an inner one before the folder it's in. */
	heldFolders(): FolderMove[] {
		return [...this.folders].sort((a, b) => b.from.length - a.from.length);
	}

	/** Those a person or an agent has to say yes to. */
	asked(): HeldFolderMove[] {
		return this.folders.flatMap(({ from, to, others }) => (others ? [{ from, to, others }] : [])).sort((a, b) => a.from.localeCompare(b.from));
	}

	/** A folder was moved here from `from` to `to`: one moved before goes further, or is back where the vault has it. */
	async folderMoved(from: string, to: string): Promise<void> {
		const known = this.folders.some((f) => f.to === from);
		const above = this.heldFolders().find((f) => within(from, f.to));
		const moved = this.folders.map((f) => (within(f.to, from) ? { ...f, to: to + f.to.slice(from.length) } : f));
		if (!known) moved.push({ from: above ? above.from + from.slice(above.to.length) : from, to, others: null });
		await this.setFolders(moved.filter((f) => f.from !== f.to));
	}

	/** @returns whether that says something new */
	async countOthers(folder: FolderMove, others: number): Promise<boolean> {
		if (folder.others === others) return false;
		await this.setFolders(this.folders.map((f) => (f.from === folder.from && f.to === folder.to ? { ...f, others } : f)));
		return true;
	}

	/** The folder's move is over: its files go one by one now, as any other. */
	async folderGoes(folder: FolderMove): Promise<void> {
		await this.setFolders(this.folders.filter((f) => f.from !== folder.from || f.to !== folder.to));
	}

	private async setFolders(folders: FolderMove[]): Promise<void> {
		this.folders = folders;
		await this.store.set(FOLDERS, folders);
	}

	/** Whether a file moved here only as part of a folder whose move is held. */
	withFolder(move: OwedMove, path: string): boolean {
		return this.folders.some((f) => within(path, f.to) && within(move.from, f.from));
	}

	/**
	 * @description Why nothing may go up at a path for now, or null when no move is in the way.
	 * @param fileId - the file whose record is at the path; undefined: none
	 */
	whyAt(path: string, fileId: string | undefined): string | null {
		const folder = this.folders.find((f) => within(path, f.to));
		if (folder) return `Its folder is still "${folder.from}" in the vault; it goes once that move does.`;
		const move = fileId === undefined ? undefined : this.files.get(fileId);
		if (move) return move.why;
		const lower = path.toLowerCase();
		for (const m of this.files.values()) if (m.from.toLowerCase() === lower && m.fileId !== fileId) return 'The vault still has the file that was here before; this one goes once that one’s move does.';
		return null;
	}
}

/**
 * @description What the server's refusal of a move means, for whoever moved the file.
 * @param at - the file's path in the vault (`from`) and here (`to`), and whether it may only be read (`readOnly`)
 * @param claim - for `claimed`: who holds the folder
 * @param hidden - the hidden folders this machine was given
 */
export function whyNotMoved(code: ErrorCode, { from, to, readOnly }: { from: string; to: string; readOnly: boolean }, claim?: Claim, hidden: readonly string[] = []): Pick<OwedMove, 'why' | 'waits' | 'back'> {
	const refused = (why: string, back?: OwedMove['back']) => ({ why, waits: false, back });
	switch (code) {
		case 'claimed':
			return { why: claim ? `${claim.name} is working in ${claim.folder} (on ${claim.machine}); it moves once that folder is free.` : ERROR_MESSAGES.claimed, waits: true, back: undefined };
		case 'conflict':
		case 'not-found':
			return { why: 'It changed in the vault at the same moment; it moves at the next pass.', waits: true, back: undefined };
		case 'path-taken':
			return refused('The vault already has a file with this path, which this machine doesn’t have. Give this one another name.');
		case 'forbidden': {
			if (readOnly) return refused('You may only read this file, so it can’t be moved.', 'copy');
			const problem = newParts(from, to).flatMap((part) => agentNameProblem(part) ?? [])[0];
			if (problem) return refused(`Its new name ${problem}. Give it another one.`);
			if (hiddenFromAgents(to, hidden)) return refused(`Names that start with a dot${hidden.length ? ` (but in ${hidden.join(', ')})` : ''} or that logins go by never go to the vault. Give it another one.`);
			return refused('You may not write here, so it wasn’t moved.', 'move');
		}
		default:
			return refused(`It wasn’t moved: ${ERROR_MESSAGES[code]}`);
	}
}

/**
 * @description What to say of a file moved here that the vault has somewhere else, as things are now.
 * → KEY: it names the place the vault has it at now, and never says "back": others may have moved it since, and whoever puts it where it came from
 *   undoes that for everybody. Nor is anybody sent to a place where another file is.
 * @param here - where it is on this machine
 * @param place - whether nothing is at `from` here; null: it isn't sure that the vault has it there still
 */
export function whyStillThere({ from, code, why, back }: OwedMove, here: string, place: { isFree: boolean } | null): string {
	if (code === null) return why;
	const elsewhere = back === 'move' ? ' Move it to a folder you may write in.' : '';
	if (!place) return `${why}${elsewhere} Others may have moved it in the vault meanwhile: leave that as it is.`;
	if (!back) return `${why} In the vault it is "${from}".`;
	if (!place.isFree && from.toLowerCase() !== here.toLowerCase()) return `${why}${elsewhere} In the vault it is "${from}", and this machine has another file there: don't replace that one.`;
	return `${why} Move it to "${from}", where the vault has it${back === 'copy' ? ', and copy it if you want it here too.' : ', or to a folder you may write in.'}`;
}

/** The parts of a new path that aren't its old one's: what whoever moved it chose. */
function newParts(from: string, to: string): string[] {
	const was = from.split('/');
	const parts = to.split('/');
	const same = parts.findIndex((part, i) => part !== was[i]);
	return same < 0 ? [] : parts.slice(same);
}
