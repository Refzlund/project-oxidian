import { ERROR_MESSAGES, LIMITS, SyncError, type FilesAtAnswer } from '@oxidian/protocol';
import { syncs } from '@oxidian/paths';
import type { Api } from './api';
import { classify, textHash, type Ctx } from './context';

/*
	──────────────────────────────
	  Has the server this file?
	──────────────────────────────
	`SyncEngine.atServer`: for some paths, whether the server has exactly what the files on this disk hold. For somebody
	outside sync who waits for that (the plugin's `asked.ts`) and may delete the file next, so a wrong yes is the one answer
	that must not happen.

	→ KEY: yes is the server's word alone, given for this very question: its hash for exactly this path, compared with the bytes
	  just read from the disk. What this device remembers (its records, what it put into a socket, that it's connected) is only
	  used to say why not. Each of those was a wrong yes once: a socket that was dead for half a minute, a move or a plugin's
	  files that couldn't be put in place, a note closed before its text was written (server/tests/e2e-at-server.test.ts).
	→ KEY: any doubt is `waiting` or `unknown`.
	→ KEY: a file's hash may be from an earlier read (`Read`), but only where whoever asks says that the file is certainly as it was then
	  (`AskedAlong.sign`). The server's word is always a new one.
*/

/** SHA-256 over bytes as they are read, so a large file is never held whole. */
export interface ByteHash {
	update(bytes: Uint8Array): unknown;
	/** In lower-case hex. */
	digest(): string;
}

/**
 * Why a file won't get there as things are:
 * - `too-large`: the server takes nothing this size;
 * - `server-limit`: the server is over its requests for the day; it goes by itself once that starts anew;
 * - `read-only`: this person may only read it;
 * - `not-synced`: it never leaves this device (excluded, in a Git repository or `node_modules`, one device's own file);
 * - `kept-off`: no file here, as this device was told not to keep it: the server may have one;
 * - `placeholder`: only a stand-in is here, as the file is on demand; the server has the file itself;
 * - `not-exact`: a note whose bytes aren't plain UTF-8 text (a byte order mark, another encoding): the server has its text;
 * - `conflict-limit`: it clashes too often, and waits for the person to allow more copies;
 * - `deletes-paused`: it was deleted here with many others, and waits for the person to say so;
 * - `refused`: the server took it for wrong.
 */
export type WhyNot = 'too-large' | 'server-limit' | 'read-only' | 'not-synced' | 'kept-off' | 'placeholder' | 'not-exact' | 'conflict-limit' | 'deletes-paused' | 'refused';

/** Why it can't be told. `old-server`: it doesn't know the question; `large-note`: over `LIMITS.noteTextsNoteMax`, which it doesn't hash. */
export type WhyUnknown = 'offline' | 'sync-off' | 'unreadable' | 'old-server' | 'large-note';

/** What `SyncEngine.atServer` answers for a path. */
export type AtServer =
	/** The server has the content with this SHA-256 (of the file's bytes), which is what the file holds. */
	| { state: 'synced'; hash: string }
	| { state: 'waiting' }
	/** No file here, and none on the server that this person sees. (One deleted here is `waiting` until the server has that.) */
	| { state: 'missing' }
	| { state: 'refused'; reason: WhyNot }
	| { state: 'unknown'; reason: WhyUnknown };

/** What keeps a file from going, as the engine's last looks found it. */
export interface InTheWay {
	/** What stopped the last pass, or `off`: this device won't connect again (it was removed, or Oxidian is too old). */
	stopped: 'offline' | 'limited' | 'off' | null;
	/** This device was told not to keep the path. */
	keptOff: boolean;
	/** Deletes wait for the person (the brake). */
	deletesPaused: boolean;
	/** This person may only read the file at the path. */
	readOnly: boolean;
	/** It waits for more conflict copies to be allowed. */
	conflictLimit: boolean;
	/** The message its last look failed with. */
	failed: string | undefined;
}

/** What a file held when it was read. `content`: as the server hashes it; `bytes`: the SHA-256 of its bytes. */
interface Held {
	content: string;
	bytes: string;
}

/** What a file held, and its sign (`AskedAlong.sign`) then. */
export interface Read extends Held {
	sign: string;
}

/** What a file here holds; null: there is none. */
type Here = Held | null;

/** For whoever asks about many files, often, or for several at a time. */
export interface AskedAlong {
	/** By path: what was read, for the next question. This puts in what it reads; whoever asks takes out what is old. */
	reads: Map<string, Read>;
	/**
	 * Something that is another one after every write to a file, however soon after: asked before a file is read, and after. null: that can't be said of it, or
	 * not yet, and so it's read each time.
	 */
	sign(path: string): Promise<string | null>;
	/** Waited for between two files, and between the pieces of a large one, so that others can be answered meanwhile. False: nobody wants this answer any more. */
	goOn(): Promise<boolean>;
	/** Whether the server is to be asked now about what was read since it was asked last, however much is still to be read. */
	isDue(): boolean;
	/** Told these answers then. */
	soFar(answers: ReadonlyMap<string, AtServer>): void;
}

/**
 * @description Whether the server has what the files at `paths` hold (see the top of this file). Sends nothing of them: what
 *   isn't there is `waiting` until a pass has looked, or says what is in its way.
 * @param sha256 - made anew for each file, right before it's read; one that isn't read has none made
 * @param way - what is in a path's way
 * @returns an answer for each path; when nobody wants them any more (`AskedAlong.goOn`), those there were
 */
export async function atServer(
	ctx: Ctx,
	api: Pick<Api, 'filesAt'>,
	paths: readonly string[],
	sha256: (path: string) => ByteHash,
	way: (path: string) => InTheWay,
	along?: AskedAlong
): Promise<Map<string, AtServer>> {
	const answers = new Map<string, AtServer>();
	let some = new Map<string, AtServer>();
	let ask = new Map<string, Here>();
	/** It isn't asked more often than it has to be while it gives no answer: each time may take as long as a request waits. */
	let isReached = true;
	/** Asks the server about what was read since the last time. */
	const settle = async () => {
		const asked = await askAbout(ctx, api, ask, way);
		isReached = asked.isReached;
		for (const [path, answer] of asked.answers) some.set(path, answer);
		for (const [path, answer] of some) answers.set(path, answer);
		const told = some;
		some = new Map();
		ask = new Map();
		return told;
	};

	for (const path of new Set(paths)) {
		if (along && !(await along.goOn())) return answers;
		if (isReached && along?.isDue()) along.soFar(await settle());
		try {
			const here = await readHere(ctx, path, sha256, way(path), along);
			if (here && 'state' in here) some.set(path, here);
			else ask.set(path, here);
		} catch {
			// RECOVER: another program holds it, say. Whoever asked is told so, and may ask again.
			some.set(path, { state: 'unknown', reason: 'unreadable' });
		}
	}
	await settle();
	return answers;
}

/** The answers for files that were read, by the server's word now. */
async function askAbout(ctx: Ctx, api: Pick<Api, 'filesAt'>, ask: ReadonlyMap<string, Here>, way: (path: string) => InTheWay) {
	const answers = new Map<string, AtServer>();
	let isReached = true;
	try {
		const there = await askServer(api, [...ask.keys()]);
		for (const [path, here] of ask) {
			// RECOVER: a note that is read once more for this, and can't be now. The others have their answers.
			const is = await compare(ctx, path, here, there.get(path), way(path)).catch((): AtServer => ({ state: 'unknown', reason: 'unreadable' }));
			answers.set(path, is);
		}
	} catch (e) {
		// RECOVER: said to whoever asked. Nothing is taken for synced.
		isReached = false;
		for (const path of ask.keys()) if (!answers.has(path)) answers.set(path, unanswered(e));
	}
	return { answers, isReached };
}

/** What the file at `path` holds, or the answer when the server needn't be asked: what only this device can say. */
async function readHere(ctx: Ctx, path: string, sha256: (path: string) => ByteHash, way: InTheWay, along?: AskedAlong): Promise<Here | AtServer> {
	if (way.stopped === 'off') return { state: 'unknown', reason: 'sync-off' };
	if (!syncs(classify(ctx, path))) return { state: 'refused', reason: 'not-synced' };
	const stat = await ctx.fs.stat(path);
	const rec = ctx.tree.get(path);
	if (!stat) {
		if (rec ?? ctx.tree.leftAt(path)[0]) return way.deletesPaused ? { state: 'refused', reason: 'deletes-paused' } : notThere(way);
		return way.keptOff ? { state: 'refused', reason: 'kept-off' } : null;
	}
	// Not read for nothing, over and over, while a large one is on its way.
	if (!rec || (rec.kind === 'blob' && rec.size !== stat.size)) return notThere(way);

	const held = await heldBy(ctx, path, sha256, along);
	const after = await ctx.fs.stat(path);
	// Written while it was read: what was read may never have been in it.
	if (after?.size !== stat.size || after.mtime !== stat.mtime) return { state: 'waiting' };
	if (rec.placeholder && rec.hash === (rec.kind === 'note' ? held.bytes : held.content)) return { state: 'refused', reason: 'placeholder' };
	return held;
}

/** What a file holds: from the disk, unless it's certainly as it was when it was read before. */
async function heldBy(ctx: Ctx, path: string, sha256: (path: string) => ByteHash, along?: AskedAlong): Promise<Held> {
	const sign = (await along?.sign(path)) ?? null;
	const before = along?.reads.get(path);
	if (before && sign !== null && before.sign === sign) return before;
	along?.reads.delete(path);

	const hash = sha256(path);
	const each = async (bytes: Uint8Array) => {
		hash.update(bytes);
		if (along && !(await along.goOn())) throw new Error('Nobody wants to know any more.');
	};
	const { hash: content } = await ctx.transfers.hashFile(path, each);
	const held = { content, bytes: hash.digest() };
	// → KEY: the same before and after, or what was read may be of neither.
	if (along && sign !== null && (await along.sign(path)) === sign) along.reads.set(path, { ...held, sign });
	return held;
}

/** What the server has at a path: null when it said that there is nothing. A path that isn't in it wasn't answered. */
type There = Map<string, FilesAtAnswer['files'][string] | null>;

/** @throws what asking the server throws, and when what comes back is no answer (a hotel's sign-in page, say) */
async function askServer(api: Pick<Api, 'filesAt'>, paths: string[]): Promise<There> {
	const there: There = new Map();
	for (let left = paths; left.length; ) {
		const answer = await api.filesAt(left.slice(0, LIMITS.filesAtBatch));
		if (!answer?.files || !Array.isArray(answer.none) || !Array.isArray(answer.later) || answer.later.length >= left.length) throw new SyncError('server-error');
		for (const [path, file] of Object.entries(answer.files)) there.set(path, file);
		for (const path of answer.none) there.set(path, null);
		left = [...answer.later, ...left.slice(LIMITS.filesAtBatch)];
	}
	return there;
}

async function compare(ctx: Ctx, path: string, here: Here, there: FilesAtAnswer['files'][string] | null | undefined, way: InTheWay): Promise<AtServer> {
	// (The server has just answered: what stopped the last pass is over, or isn't the network.)
	const waits = () => notThere({ ...way, stopped: null });
	if (!here) return there === null ? { state: 'missing' } : waits();
	if (!there) return waits();
	if (there.kind !== 'note') return there.hash === here.content ? { state: 'synced', hash: here.bytes } : waits();
	if (there.hash === null) return { state: 'unknown', reason: 'large-note' };
	if (there.hash === here.bytes) return { state: 'synced', hash: here.bytes };
	return (await textHash(await ctx.fs.readText(path))) === there.hash ? { state: 'refused', reason: 'not-exact' } : waits();
}

/** Why the server gave no answer. */
function unanswered(e: unknown): AtServer {
	const code = e instanceof SyncError ? e.code : null;
	if (code === 'rate-limited') return { state: 'refused', reason: 'server-limit' };
	if (code === 'not-found') return { state: 'unknown', reason: 'old-server' };
	if (code === 'revoked' || code === 'unauthorized' || code === 'outdated-client') return { state: 'unknown', reason: 'sync-off' };
	return { state: 'unknown', reason: 'offline' };
}

/** The server hasn't got it: why, when something is known to be in the way. */
function notThere(way: InTheWay): AtServer {
	if (way.readOnly) return { state: 'refused', reason: 'read-only' };
	if (way.conflictLimit) return { state: 'refused', reason: 'conflict-limit' };
	if (way.failed === ERROR_MESSAGES['too-large']) return { state: 'refused', reason: 'too-large' };
	if (way.failed === ERROR_MESSAGES['bad-request']) return { state: 'refused', reason: 'refused' };
	if (way.stopped === 'limited' || way.failed === ERROR_MESSAGES['rate-limited']) return { state: 'refused', reason: 'server-limit' };
	return way.stopped === 'offline' ? { state: 'unknown', reason: 'offline' } : { state: 'waiting' };
}
