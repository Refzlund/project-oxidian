import { foldPath } from '@oxidian/paths';
import type { CommitOp, CommitResult, FileId } from '@oxidian/protocol';
import type { Api } from './api';
import { alikeTexts } from './missed-moves';
import type { LocalStore } from './ports';

/*
	──────────────────────────────
	   Private again by itself
	──────────────────────────────
	A file that its person marked Private by itself went, for longer than this device waits, and is there again: a program was slow to put the
	new one in its place, or she has it back from the deleted files. For the server that is a new file. It holds it back from whoever was kept
	from the old one (left-closed.ts there), but the mark was the old one's: with none of its own, the new one only waits to be shared.

	→ KEY: so it gets the mark that the last file at its place had, if it's the same or that one with changes. The server still knows that mark, and
	  what the old one held. One that holds something else is another file, and only waits, as ever.
	→ KEY: only while it waits. What she has shared by then stays shared, however late the server can be asked.
	→ NOTE: not one that was deleted elsewhere while something was written in it here (`CommitOp.was`): that only waits, and she is told of it.
	→ NOTE: one that can't be looked at holds up none of the others. It's looked at again if the server is only out of reach, and else it waits, as ever.
	→ NOTE: the server is asked only when it said that something new waits (`CommitResult.waits`), which it seldom does; an older one never says it.
*/

/** Store key: the new files that wait to be looked at, while the server is out of reach. */
const OWED = 'mark-again';

/** A new file of this device: `was` is the deleted file it surely is, where she asked for that one back. */
interface Made {
	fileId: FileId;
	path: string;
	was?: FileId;
}

/** What this asks of its engine. */
export interface MarkedAgainPorts {
	api: Pick<Api, 'pathSettings' | 'setPathSetting' | 'deletedFiles' | 'heldFiles' | 'noteVersions' | 'noteVersion' | 'versions'>;
	store: LocalStore;
	/** What a file here holds, as the server names a content; and its text, where it's one that has a text. Null: it isn't there. */
	holds(path: string): Promise<{ hash: string; text: string | null } | null>;
	/** Whether something failed that may go well the next time. */
	passes(e: unknown): boolean;
	/** The text of a kept version, from its pieces. */
	textOf(chunks: { hash: string; size: number }[]): Promise<string>;
}

/** See the top of this file. */
export class MarkedAgain {
	private owed: Made[] | null = null;
	private looking: Promise<void> = Promise.resolve();
	/** Deleted files she asked for back, by where each was put. */
	private readonly back = new Map<string, FileId>();

	constructor(private readonly ports: MarkedAgainPorts) {}

	/** She has the deleted file `was` back, at `path`, from where `goesUp` sends it. */
	async isBack(path: string, was: FileId, goesUp: () => Promise<void>): Promise<void> {
		this.back.set(path, was);
		try {
			await goesUp();
		} finally {
			this.back.delete(path);
		}
	}

	/** Something new waits: which files a commit made. */
	made(ops: readonly CommitOp[], results: readonly CommitResult[]): Promise<void> {
		const fresh = ops.flatMap((op, i): Made[] => {
			const result = results[i];
			if (!result?.ok || !(op.op === 'note' || (op.op === 'put' && !op.fileId)) || op.was) return [];
			const was = this.back.get(op.path);
			return [{ fileId: result.fileId, path: op.path, ...(was && { was }) }];
		});
		return this.look(fresh);
	}

	/**
	 * @description Looks at these, and at those that are still owed one.
	 * @throws what kept one of them from being looked at, once all of them were
	 */
	look(fresh: readonly Made[] = []): Promise<void> {
		const look = async () => {
			const { store } = this.ports;
			this.owed ??= (await store.get<Made[]>(OWED)) ?? [];
			if (!fresh.length && !this.owed.length) return;
			this.owed.push(...fresh);
			if (fresh.length) await store.set(OWED, this.owed);
			const failed = await this.markThem(this.owed);
			this.owed = failed.filter(({ e }) => this.ports.passes(e)).map(({ file }) => file);
			await (this.owed.length ? store.set(OWED, this.owed) : store.delete(OWED));
			if (failed.length) throw (failed.find(({ e }) => !this.ports.passes(e)) ?? failed[0]).e;
		};
		return (this.looking = this.looking.catch(() => undefined).then(look));
	}

	/**
	 * @returns those that couldn't be looked at, and why
	 * @throws what kept the server from being asked at all
	 */
	private async markThem(made: readonly Made[]): Promise<{ file: Made; e: unknown }[]> {
		const { api } = this.ports;
		const marked = new Set((await api.pathSettings()).flatMap(({ kind, target }) => (kind === 'file' ? [target] : [])));
		if (!marked.size) return [];
		// (The last one that went from a place comes first.)
		const deleted = await api.deletedFiles();
		const before = made.flatMap((file) => {
			const was = deleted.find(({ fileId, path }) => (file.was ? fileId === file.was : foldPath(path) === foldPath(file.path)));
			return was && marked.has(was.fileId) && !marked.has(file.fileId) ? [{ file, was }] : [];
		});
		if (!before.length) return [];
		const waits = new Set((await api.heldFiles()).flatMap(({ fileId, reason }) => (reason === 'waiting' || reason === 'was-closed' ? [fileId] : [])));
		const failed: { file: Made; e: unknown }[] = [];
		for (const { file, was } of before) {
			try {
				if (waits.has(file.fileId) && (file.was || (await this.isSame(file.path, was)))) await api.setPathSetting('file', file.fileId, 'hidden');
			} catch (e) {
				failed.push({ file, e });
			}
		}
		return failed;
	}

	/** Whether what is at a place is what the file that went from there held, or that with changes. (Of what has no text, its name says it.) */
	private async isSame(path: string, was: { fileId: FileId; kind?: 'note' | 'blob' }): Promise<boolean> {
		const { api } = this.ports;
		const now = await this.ports.holds(path);
		if (!now) return false;
		let before: string;
		if (was.kind === 'note') {
			const [last] = (await api.noteVersions(was.fileId)).versions;
			if (!last) return false;
			before = (await api.noteVersion(was.fileId, last.n)).text;
		} else {
			const [last] = (await api.versions(was.fileId)).versions;
			if (!last) return false;
			if (last.hash === now.hash || now.text === null) return true;
			before = await this.ports.textOf(last.chunks);
		}
		return now.text !== null && (now.text === before || alikeTexts(before, now.text));
	}
}
