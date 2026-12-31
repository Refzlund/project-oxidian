import type { CommitOp, CommitResult, Principal } from '@oxidian/protocol';
import type { Files, WorkerBaseFacts, WorkerFacts } from './files';
import type { NoteHistory } from './note-history';
import type { People } from './people';
import type { NoteSegments } from './segments';
import type { Sharing } from './sharing';
import type { Sql } from './sql';

/**
 * What the services beside the vault's core (agent-files.ts, folder-state.ts, lanes.ts) may use of it, so each lives in
 * a file of its own. `VaultCore` makes one for all of them.
 *
 * → KEY: reading goes through `sharing.level` with the caller's `people.authorize(p)`, and writing through `commit` and
 *   `setNoteText`, which check the caller themselves. Nothing here writes a file's rows directly: what a service changes
 *   is then held, logged, kept in history and sent on exactly as a device's own change is.
 */
export interface VaultHost {
	readonly sql: Sql;
	readonly configDir: string;
	readonly people: People;
	readonly files: Files;
	readonly sharing: Sharing;
	readonly segments: NoteSegments;
	readonly history: NoteHistory;
	now(): number;
	/**
	 * Commits as the caller, as `POST commit` does (`VaultCore.commit`). `facts`: one per op, needed for a `put` of a `.md`
	 * kept whole or of a `.base` (the Worker reads them from storage; a copy of a file the vault has takes them from its row).
	 */
	commit(p: Principal, ops: CommitOp[], facts?: (WorkerFacts | WorkerBaseFacts | null)[]): CommitResult[];
	/**
	 * Makes a live note's whole text `text`, as the smallest edit that does it: open editors follow, and its history keeps
	 * the text before when it's due.
	 * @throws not-found or forbidden, as any edit of the caller's
	 */
	setNoteText(p: Principal, fileId: string, text: string): void;
	/**
	 * Whether somebody else has just written in a note, with the caller not told of it yet: a delete of theirs would take along words they
	 * can't have seen. True once: the caller is told of it by what is made of that, so asked again it's false, until somebody writes in it again.
	 */
	unheard(p: Principal, fileId: string): boolean;
	/** The caller has been shown the whole of a note: `unheard` is false until somebody else writes in it. */
	shown(p: Principal, fileId: string): void;
	/** Runs `make`, which copies a live note into a lane, in an exact folder too (`FolderState.copied`). */
	copied<T>(make: () => T): T;
	/** A person, or an agent of theirs, is about to make a file: see `FolderState.markChosen`. */
	markChosen(personId: string, path: string): void;
	/** A lane was merged or discarded: see `FolderState.laneClosed`. */
	laneClosed(folder: string): void;
	/** Tells every connected device the log moved (after `commit` this is done already). */
	announceHead(): void;
	/** Sends `changed` to connected plugins: `agents` to one person's, `folders` to everyone's. Gathered (`LIMITS.agentNudgeMs`). */
	nudge(what: 'agents' | 'folders', personId?: string): void;
}

/** What a caller is about to do to a path, for the checks that can refuse it (`FolderState.beforeWrite`). */
export type WriteKind = 'put' | 'note' | 'delete' | 'move' | 'edit';
