import { SyncError, type AgentTool, type AgentToolAnswers, type AgentToolArgs, type ChunkRef, type Principal } from '@oxidian/protocol';
import type { VaultHost } from './vault-host';

/*
	──────────────────────────────
	   Agent tools, in the vault
	──────────────────────────────
	The half of the agent tools (`protocol/agent-tools.ts`) that needs the vault: finding a file by its path as the caller
	sees it, listing, a note's text, and every write. Text files that aren't notes are chunks in storage, which only the
	Worker reads: for those this answers `needs`, and http/agent-tools.ts finishes the call.

	→ TODO(owner, tools): the bodies.
*/

/** What the vault answers a tool call: done, or what the Worker must read or store to finish it. */
export type AgentToolReply<T extends AgentTool = AgentTool> =
	| { done: AgentToolAnswers[T] }
	/** The text files (not notes) the call is about, each with its current content's chunks, for the Worker to read. */
	| { needs: { path: string; fileId: string; version: number; hash: string; size: number; chunks: ChunkRef[] }[]; next?: string }
	/** `write` or `edit` of a file kept whole: the Worker stores the new content and commits it (`base` null: a new file). */
	| { store: { path: string; fileId?: string; base: number | null } };

/** The agent tools' vault side. */
export class AgentFiles {
	constructor(private readonly host: VaultHost) {}

	/**
	 * Runs one tool as the caller. `args` have been checked against `AGENT_TOOLS[tool]`.
	 * @throws not-found for a path the caller may not see, or that isn't there; forbidden, path-taken, changed (detail:
	 *   `{ version }`), conflict, too-large, claimed, delete-brake, as their messages say
	 */
	run<T extends AgentTool>(p: Principal, tool: T, args: AgentToolArgs<T>): AgentToolReply<T> {
		this.host.people.authorize(p);
		void [tool, args];
		throw new SyncError('not-found');
	}
}
