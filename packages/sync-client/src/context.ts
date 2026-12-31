import { ofAWrite } from './cut-short';
import type { AsPut } from './as-put';
import type { MadeEmpty } from './made-empty';
import type { MayBe } from './may-be';
import { codeCopyDir, UNSAVED, type OwnUpdates } from './plugin-code';
import type { PluginStaging } from './plugin-staging';
import { sha256 } from '@oxidian/content';
import { classifyPath, conflictName, parseConflictName, syncs, type PathClass } from '@oxidian/paths';
import { SyncError, LIMITS, utf8, type Claim, type CommitResult, type FileId, type FileMeta, type NoteHas } from '@oxidian/protocol';
import type { Api } from './api';
import type { Emitter, EngineEvents } from './events';
import type { JustWritten, Older } from './just-written';
import type { LatelyGone } from './lately-gone';
import type { NoteDocs } from './live-notes';
import { sameStat } from './landing';
import type { NoteMerges } from './note-merges';
import type { OutgoingGate } from './outgoing';
import type { WriteHow } from './note-sync';
import type { Progress } from './progress';
import type { Clock, LocalStore, Stat, VaultFs } from './ports';
import type { Transfers } from './transfers';
import type { TreeRecord, TreeStore } from './tree';

/** What the blob and note executors share. */
export interface Ctx {
	api: Api;
	fs: VaultFs;
	store: LocalStore;
	tree: TreeStore;
	transfers: Transfers;
	notes: NoteDocs;
	events: Emitter;
	progress: Progress;
	clock: Clock;
	label: string;
	configDir: string;
	exclusions: string[];
	/** The person's own per-device files (see `PathContext.deviceFiles`). */
	deviceFiles: string[];
	/** Git repositories in the vault, from the last scan, and those met since (`inRepo`). */
	gitRepos: string[];
	/** Paths this device leaves alone besides (`Ports.ignored`): classified `skipped`. */
	ignored?: (path: string) => boolean;
	/** Asked before any content goes up, and keeps what is held here (outgoing.ts). */
	leaving: OutgoingGate;
	/**
	 * Whether a path is in an EXACT folder (`FoldersState.exact`, as last heard): nothing there is merged or edited live,
	 * and a `.md` made there syncs as a whole file.
	 */
	isExact(path: string): boolean;
	/** Asks the server again which folders are exact. A server without them, or out of reach: as last heard. */
	learnFolders(): Promise<void>;
	/** The server refuses this agent's deletes for now (`delete-brake`): no more are sent in this pass. */
	deletesHeld: boolean;
	/**
	 * On a machine that counts its deletes (`Ports.deleteBrake`), the missing files the scan under way counted and may delete in
	 * the vault; empty outside one. Null on people's devices, where `askedAbout` says it.
	 * → KEY: a missing file met anywhere else is no delete yet. The server's log tells of this machine's own uploads as well:
	 *   read after `rm -rf`, it met the files one by one, and deleted each past the brake.
	 */
	counted: ReadonlySet<string> | null;
	/**
	 * Whether the delete of the missing file at a path has to wait: the person is asked about it, and hasn't answered, or it wasn't
	 * counted with the others yet, which is done in a moment then (`SyncEngine.isCounted`).
	 */
	askedAbout(path: string): boolean;
	/**
	 * Whether another program took the file at a path away only just now: what was to be written there waits until it's sure what becomes of it
	 * (`SyncEngine.isAway`). Asked right before that is written: a program that saves by replacing the file would write over it.
	 * @param hasWords - a note waits so with words of others that came already (`newWords`)
	 */
	comesLater(path: string, hasWords?: boolean): Promise<boolean>;
	/**
	 * Notes (ids) that wait so, with words of others that came already.
	 * → KEY: kept in the store with what waits. Once fetched, nothing else says that those are new, and after a restart the note would count as deleted here.
	 */
	readonly newWords: Set<string>;
	/** Notes (ids) whose file was gone as an editor let go of them, since the last scan: deleted or moved with sync at work. */
	readonly goneAtClose: Set<string>;
	/** The server refused the delete of the file at a path, as this person may only read there. */
	notTheirs(path: string): void;
	/**
	 * Whether an edit of a note made here may never have reached the server, so its text is kept when the note goes. On an agent's machine,
	 * true once too often only keeps a copy. A person is told of that copy, so there it's one that surely didn't (`NoteDocs.isOnlyHere`).
	 */
	notTaken(fileId: string): boolean;
	/** What went missing on an agent's machine: told before a file is put back there, or read in from the disk. Null on a person's. */
	gone: LatelyGone | null;
	/** Conflict copies made in this pass: past the cap, the pass stops making more. */
	conflicts: number;
	/** Conflict copies this device made in the last day, by original path (kept across restarts). */
	conflictLog: { path: string; at: number }[];
	/** Files the person allowed one more copy of past the day's or the vault's cap (after being asked). */
	conflictAllowed: Set<string>;
	saveConflictLog(): Promise<void>;
	/**
	 * Paths the server refused (only an admin may change them), with the content refused, or `REFUSED_DELETE`, so they aren't
	 * retried.
	 */
	refused: Map<string, string>;
	/** Oxidian's own code files that stay as this device has them, by path: what was looked at then (see `keepsOwnBuild`). */
	keptOwn: Map<string, string>;
	/** File ids of notes an editor holds (by id, so a rename keeps the hold): the engine never writes them. */
	held: Set<string>;
	/**
	 * Notes an editor let go of, by id, whose file hasn't been written since: how to (see `WriteHow`). Whatever looks at
	 * the note first writes it so, not only the write queued as it was let go: the file may hold an older save of the
	 * editor's own, which would be read in as a change to the text from before it opened.
	 */
	letGo: Map<string, () => WriteHow>;
	/**
	 * Notes that were open in a view, by id, over whose file another program may have put another one: what it put there, and what the file
	 * held before. Nothing opens such a note live, nor takes the file into it, before the server said what becomes of it (`putOver`).
	 * → KEY: the file may have something else in it by then, and be written here: which one was put there is told by this alone (`putAt`: the file's time then).
	 */
	inQuestion: Map<string, { text: string; had?: string; putAt?: number }>;
	/**
	 * What the file and the document of a note last had in common, by its id, as a view of it saved it or took it in. The store has that from before the
	 * note was opened, and everything written since would be new to both. Until it's agreed again (`agree`).
	 */
	savedOpen: Map<string, string>;
	/** Files that were put over one that was there, until they went up. */
	asPut: AsPut;
	/** Somebody else's files that what a program put over them went beside, since this device started (`putOver`). */
	putBeside: Set<FileId>;
	/** The copies of what was written into stand-ins that were told of since this device started (`tellApart`). */
	apartTold: Set<string>;
	/** Queues another look at a path, after the current step. */
	again(path: string): void;
	/** A change made on this device to the file at `path` went up: on demand, its quiet period starts again (`SyncEngine.markUsed`). */
	changedHere(path: string): Promise<void>;
	/**
	 * Whether a move made in the vault away from `path` (of the file itself, or of a folder it's in) is queued and
	 * hasn't started. A file missing there then isn't deleted: the move decides, once it runs.
	 */
	movingFrom(path: string): boolean;
	/**
	 * Whether what is to be done with the file at `path` has to wait for a move made here that the server hasn't had yet: another file has
	 * its name by now. `then` is done after that. (`key`: what it's for; asked again meanwhile, only the last counts.)
	 */
	waitsForMove(path: string, key: string, then: () => Promise<unknown>): boolean;
	/**
	 * A file that is missing here comes back all the same: others had renamed it or written in it (`hasWords`), or it's somebody else's now, before the
	 * vault heard of the delete. Whoever deleted it on an agent's machine is told (`SyncEngine.flush`).
	 */
	cameBack(rec: Pick<TreeRecord, 'fileId' | 'path'>, hasWords?: boolean): void;
	/**
	 * A device that joined an existing vault (the switch from YAOS, a copied vault), until its first complete pass:
	 * the vault's settings win. Its own differing ones, and its own plugins and themes the vault doesn't have, are
	 * moved to `CONFIG_BACKUP` (never synced) rather than made into conflict copies or sent to everyone.
	 */
	adoptConfig: boolean;
	/** The settings files on disk when the device joined: only these are ever moved aside (a later one syncs). */
	adoptPaths: Set<string>;
	/** The settings files moved to the backup during that pass. */
	configAdopted: string[];
	/** Where a plugin's new code files wait until all of them are here (see `PluginStaging`). */
	staging?: PluginStaging;
	/** Which of this device's changes to Oxidian's own code may go to the vault. */
	ownUpdates?: OwnUpdates;
	/** Oxidian's own code as the server had it when this pass first asked (see `ownCodeOnServer`). */
	ownCodeThere?: Promise<Map<string, FileMeta>> | null;
	/**
	 * The answer of a request, or a failure as soon as the engine stops: a reload waits for the engine's end, and a new one starts then on the same
	 * store, where nothing that this one learns later may be written.
	 */
	whileStarted<T>(answer: Promise<T>): Promise<T>;
	/** Resolves where the folder is still the one that sync started in (`SyncEngine.ownFolder`). @throws where it isn't, or can't be asked */
	ownFolder: () => Promise<void>;
	/** How a note no editor holds is merged when it changed on the disk and in its document at once. */
	merges: NoteMerges;
	/** What this device just wrote into files, which another program that saves one now may not have read. */
	justWritten: JustWritten;
	/** The older text that what a file holds now is a change of, by how it was saved (`JustWritten.older`, `Ports.savedHere`). */
	olderThan(path: string, fileId: string, now: string, last: string): Promise<Older | null>;
	/** New notes Obsidian made empty, until their first upload (it says so: see `MadeEmpty`). */
	madeEmpty: MadeEmpty;
	/** The files missing here, for new ones that may be one of them. */
	mayBe: MayBe;
}

export const CONFIG_BACKUP = '.oxidian/config-backup/';

/** What deciding a path's class needs of the context: the settings folder, exclusions, git repositories, per-device files. */
export type PathScope = Pick<Ctx, 'configDir' | 'exclusions' | 'gitRepos' | 'deviceFiles' | 'ignored'>;

export const classify = (ctx: PathScope, path: string): PathClass =>
	ctx.ignored?.(path)
		? 'skipped'
		: // → NOTE: only here, not in `classifyPath`, which the server asks too: a server that turned such copies down would
			//   have devices on an older Oxidian offer them again at every pass.
			ofAWrite(path) || codeCopyDir(ctx, path) !== null
			? 'device-local'
			: classifyPath(path, { configDir: ctx.configDir, exclusions: ctx.exclusions, gitRepos: ctx.gitRepos, deviceFiles: ctx.deviceFiles });

/**
 * Whether sync sends `path` to the server at all, by the same rule its passes use: a file in a git repository
 * (as of the last scan), a per-device file or an excluded one never leaves this device.
 */
export const willSync = (ctx: PathScope, path: string): boolean => syncs(classify(ctx, path));

export const textHash = (text: string) => sha256(utf8.encode(text));

/**
 * A conflict copy would go past a cap: the file waits (it isn't synced, and nothing is lost on this device) until
 * the next pass, or until the person allows more copies. Caps so a bug or a loop can't flood the vault: YAOS once
 * made 3,800 conflict copies.
 */
export class ConflictCapError extends Error {
	constructor(
		readonly kind: 'pass' | 'file' | 'vault',
		readonly path: string
	) {
		super(
			kind === 'pass'
				? `Too many conflicts in one pass; ${path} waits for the next.`
				: kind === 'file'
					? `${path} has clashed ${LIMITS.conflictsPerFileDay} times today; it waits until you allow more conflict copies (Oxidian settings), so a loop can't fill the vault.`
					: `The vault already holds ${LIMITS.conflictsInVault} conflict copies; ${path} waits until you tidy them or allow more (Oxidian settings).`
		);
	}
}

const DAY_MS = 86_400_000;

/** Conflict copies in the vault now, made by any device. */
export function conflictCopies(ctx: Ctx): number {
	let n = 0;
	for (const rec of ctx.tree.all()) if (parseConflictName(rec.path)) n++;
	return n;
}

/**
 * Whether `path` may have another conflict copy now, asked before work a refusal would waste (a large download).
 * Throws `ConflictCapError` past a cap, unless the person allowed one more.
 */
export function mayConflict(ctx: Ctx, path: string): void {
	if (ctx.conflicts >= LIMITS.conflictsPerPass) throw new ConflictCapError('pass', path);
	const over = overCap(ctx, path);
	if (over && !ctx.conflictAllowed.has(path)) throw new ConflictCapError(over, path);
}

/** The cap another conflict copy of `path` would go past, or null. */
function overCap(ctx: Ctx, path: string): 'file' | 'vault' | null {
	const now = ctx.clock.now();
	ctx.conflictLog = ctx.conflictLog.filter((c) => now - c.at < DAY_MS);
	if (ctx.conflictLog.filter((c) => c.path === path).length >= LIMITS.conflictsPerFileDay) return 'file';
	return conflictCopies(ctx) >= LIMITS.conflictsInVault ? 'vault' : null;
}

/** Whether the server has a file at `path` that this device knows, be it deleted here. */
const inTree = (ctx: Ctx, path: string): boolean => !!(ctx.tree.get(path) ?? ctx.tree.left(path));

/**
 * A free name for a conflict copy of `path`, counted towards the caps. Throws `ConflictCapError` past one.
 * @param whose - whose version the copy holds, as its name says: this device's, unless given
 */
export async function conflictPath(ctx: Ctx, path: string, whose = ctx.label): Promise<string> {
	mayConflict(ctx, path);
	if (overCap(ctx, path)) ctx.conflictAllowed.delete(path);
	const now = ctx.clock.now();
	ctx.conflicts++;
	ctx.conflictLog.push({ path, at: now });
	await ctx.saveConflictLog();
	let name = conflictName(path, whose, '', now);
	for (let i = 2; (await ctx.fs.stat(name)) || inTree(ctx, name); i++) {
		name = conflictName(path, `${whose} ${i}`, '', now);
	}
	ctx.madeEmpty.copied(path, name);
	return name;
}

/**
 * @description Has the file at `path` looked at again after this step, by its content: it changed while the step was at it,
 *   so nothing was written over it.
 * → KEY: its record may now be behind the server, and the log is read past that change: it must never pass as synced
 *   (`unchanged`, `sameAsSynced`), even if this look is lost (the app closed) and the disk is put back to the recorded
 *   time and bytes (a backup restore). A time no file has makes the next look read it and ask the server.
 */
export async function lookAgain(ctx: Ctx, path: string): Promise<void> {
	const rec = ctx.tree.get(path);
	if (rec) await ctx.tree.set({ ...rec, mtime: -1 });
	ctx.again(path);
}

/** `Notes/Plan.md`, 2 → `Notes/Plan 2.md`. */
function numbered(path: string, n: number): string {
	const dot = path.lastIndexOf('.');
	const slash = path.lastIndexOf('/');
	const [base, ext] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
	return `${base} ${n}${ext}`;
}

/** Another free name, for a file whose path someone else's hidden file already holds. */
export async function freePath(ctx: Ctx, path: string): Promise<string> {
	for (let i = 2; ; i++) {
		const name = numbered(path, i);
		if (!(await ctx.fs.stat(name)) && !inTree(ctx, name)) return name;
	}
}

/**
 * @description Where to keep what the server never took of the file at `path`: under its own path in `UNSAVED`, or numbered
 *   while that name holds something else.
 * → KEY: never over an earlier copy: what it holds may be nowhere else.
 * @param holdsIt - whether a copy that's there holds the very same content
 * @returns the copy's path, and whether it's `there` already (kept before, by a try that is now repeated)
 */
export async function unsavedCopy(ctx: Pick<Ctx, 'fs'>, path: string, holdsIt: (copy: string) => Promise<boolean>): Promise<{ copy: string; there: boolean }> {
	for (let i = 1; ; i++) {
		const copy = UNSAVED + (i === 1 ? path : numbered(path, i));
		if (!(await ctx.fs.stat(copy))) return { copy, there: false };
		if (await holdsIt(copy)) return { copy, there: true };
	}
}

/**
 * @description Moves the file at `path`, which holds a change the server never took, out of the vault (see `unsavedCopy`).
 * @param hash - its content, as it was read when the file was as `seen`
 * @returns where that content is kept
 */
export async function moveToUnsaved(ctx: Pick<Ctx, 'fs' | 'transfers'>, path: string, hash: string, seen: Stat): Promise<string> {
	const { copy, there } = await unsavedCopy(ctx, path, async (at) => (await ctx.transfers.hashFile(at)).hash === hash);
	if (there && sameStat(await ctx.fs.stat(path), seen)) {
		await ctx.fs.remove(path, false);
		return copy;
	}
	// Saved again since it was read: not what the copy that's there holds.
	const free = there ? (await unsavedCopy(ctx, path, async () => false)).copy : copy;
	await ctx.fs.rename(path, free);
	return free;
}

/**
 * `moveToUnsaved` for a file that is gone from the vault, or from what this device may see, and says so.
 * @param why - what is known of that, as the event says it
 * @returns where it is kept
 */
export async function putAside(ctx: Pick<Ctx, 'fs' | 'transfers' | 'events'>, path: string, hash: string, seen: Stat, why: Pick<EngineEvents['unsaved'], 'deleted' | 'closed'> = {}): Promise<string> {
	const copy = await moveToUnsaved(ctx, path, hash, seen);
	ctx.events.emit('unsaved', { path, copy, ...why });
	return copy;
}

/**
 * @description Reports that the server refused what this device did to `path`. A folder another agent's machine holds
 *   (`claimed`) isn't a failure: the file waits, and goes once the folder is free.
 */
export function reportRefused(ctx: Ctx, path: string, result: Extract<CommitResult, { ok: false }>): void {
	// → GOTCHA: with `claimed`, what the answer carries is the claim in the way, never a file.
	if (result.code === 'claimed' && result.current) return ctx.leaving.refusedByClaim(path, result.current as unknown as Claim);
	if (result.code === 'delete-brake') ctx.deletesHeld = true;
	ctx.events.emit('refused', { path, code: result.code });
}

/** In `Ctx.refused`, a delete the server refused as read-only (any other value there is a content's hash). */
export const REFUSED_DELETE = 'delete';
const NOT_DELETED = 'You may only read there, so it wasn’t deleted in the vault.';

/**
 * @description Whether a delete at `path` may be asked of the server now: not one no scan counted (`Ctx.counted`), or that
 *   the person is still asked about, not while the server holds this workspace's deletes back, nor one it refused as read-only, which stays said (`OutgoingGate`) without
 *   being asked over and over.
 */
export function mayDelete(ctx: Ctx, path: string): boolean {
	if (ctx.deletesHeld || ctx.askedAbout(path) || (ctx.counted && !ctx.counted.has(path))) return false;
	if (ctx.refused.get(path) !== REFUSED_DELETE) return true;
	ctx.leaving.forbid(path, NOT_DELETED);
	return false;
}

/**
 * @description Tells the server that a file which is missing here was deleted. Every such delete goes through this, on every device.
 * → KEY: the disk is asked once more, right before. Another program that saves by replacing the file has it back in a moment, and whatever found
 *   it missing looked before that: deleted then, it came back as a new file, without its history and its own setting.
 * @param has - of a note, what was seen of it here (`seenHere`)
 * @param at - where it was
 * @param isBack - whether it's there again, or can't be looked at: then nothing is known to be gone
 * @returns null: it's there again. Nothing was sent, and the caller sees to it that it's looked at anew
 */
export async function sendDelete(
	ctx: Pick<Ctx, 'api' | 'fs'>,
	{ fileId, base, has }: { fileId: string; base: number; has?: NoteHas },
	at: string,
	isBack = () => ctx.fs.stat(at).then((there) => !!there, () => true)
): Promise<CommitResult | null> {
	return (await isBack()) ? null : (await ctx.api.commit([{ op: 'delete', fileId, base, has }]))[0];
}

/**
 * @description What of a file was seen on this device, for its delete (`NoteDocs.seen`): only a note's version says nothing of what is in it.
 */
export async function seenHere(ctx: Pick<Ctx, 'notes'>, rec: TreeRecord): Promise<NoteHas | undefined> {
	if (rec.kind !== 'note' || rec.placeholder) return undefined;
	return ctx.notes.seen(rec.fileId, async (text) => (await textHash(text)) === rec.hash);
}

/**
 * @description The server refused the delete of a note, as it has words that this device named none of. Whether they are only the same ones in other
 *   parts, or put back: with those fetched, the note is as its file had it, and is deleted once more. So is one that somebody else has deleted since:
 *   the answer to that says so.
 */
export async function isAsSeen(ctx: Pick<Ctx, 'notes'>, rec: TreeRecord, now: FileMeta): Promise<boolean> {
	if (rec.kind !== 'note' || rec.placeholder || now.version !== rec.version || now.path !== rec.path) return false;
	try {
		await ctx.notes.sync(rec.fileId);
	} catch (e) {
		if (e instanceof SyncError && e.code === 'not-found') return true;
		throw e;
	}
	return (await textHash(await ctx.notes.text(rec.fileId))) === rec.hash;
}

/**
 * Reports a delete the server refused. On an agent's machine one refused as read-only is told once, and isn't tried again until
 * the workspace may edit there (`SyncEngine.learnLevel`); a person's device tries it at every pass, as ever.
 */
export function deleteRefused(ctx: Ctx, path: string, result: Extract<CommitResult, { ok: false }>): void {
	if (result.code === 'forbidden') ctx.notTheirs(path);
	if (result.code === 'forbidden' && ctx.api.forAgent) {
		ctx.refused.set(path, REFUSED_DELETE);
		ctx.leaving.forbid(path, NOT_DELETED);
	}
	reportRefused(ctx, path, result);
}

/** For so long a file that was just found empty may still be one that a program is saving. */
const EMPTY_FOR_MS = 500;

/**
 * @description Many programs save by emptying a file and then filling it. Waits while one that had something in it is empty, unless it has been so for
 *   a while. (On an agent's machine `OutgoingGate` waits for that.)
 * → KEY: taken as empty in that moment, all of it was taken out, with what others were writing in it.
 */
export async function whileEmpty(ctx: Pick<Ctx, 'api' | 'fs' | 'clock'>, path: string): Promise<void> {
	while (!ctx.api.forAgent) {
		const stat = await ctx.fs.stat(path);
		if (!stat || stat.size > 0 || Math.abs(ctx.clock.now() - stat.mtime) > EMPTY_FOR_MS) return;
		await new Promise<void>((done) => void ctx.clock.after(EMPTY_FOR_MS / 20, done));
	}
}

/** Text files keep their last agreed text, so the next clash can be merged line by line. */
export const BASE_TEXT_MAX = 1024 * 1024;
