import type { Level } from '@oxidian/protocol';
import { agentMayWrite, type AgentScope } from '@oxidian/access';
import { adminOnly, classifyPath } from '@oxidian/paths';
import type { FileRow } from './rows';

export interface Reader {
	person: string;
	admin: boolean;
	/**
	 * One of the person's agents, limited to its workspace (agents.ts). `admin` is then always false. `chats`: which of the
	 * chats that use the workspace this is (`AgentChangeBy.chats`), for writing down what it changes; nothing else goes by it.
	 */
	agent?: AgentScope & { chats?: readonly string[] };
}

/** How an agent is named as the one who made a change: never equal to a person's id, which holds no `:`. */
export const AGENT_EDITOR = 'agent:';

/**
 * Who to record as having made a change, and who sharing is worked out for: the person, or, for one of their agents,
 * `agent:<id>`.
 * → KEY: sharing opens a file up only for a change its OWNER made (`Sharing.recompute`), and an agent writes in its
 *   person's own files. Naming the person here would let an agent open a file to everyone, by taking `Private: true` out
 *   of a note or embedding a private picture in a shared one. Named as itself, what it would open stays held until the
 *   person shares it.
 */
export const editorOf = (reader: Reader): string => (reader.agent ? AGENT_EDITOR + reader.agent.agentId : reader.person);
/** The access an editor is (`editorOf`), by its id; null for a person, or for nobody. */
export const agentOf = (editor: unknown): string | null => (typeof editor === 'string' && editor.startsWith(AGENT_EDITOR) ? editor.slice(AGENT_EDITOR.length) : null);

/**
 * Who may do what with a file, given what `access` stores for this reader (`stored`, worked out by the sharing
 * service from rules, `Private`, embeds and the waits):
 * - personal files (settings, trash) belong to their person alone;
 * - the owner always edits their own file;
 * - shared plugin code and shared config are read-only except for admins.
 */
export function levelFor(reader: Reader, file: Pick<FileRow, 'scope' | 'owner' | 'path'>, configDir: string, stored: Level | null): Level {
	if (file.scope === 'person') return file.owner === reader.person ? 'edit' : 'hidden';
	if (file.owner === reader.person) return 'edit';
	const level = stored ?? 'hidden';
	if (level === 'edit' && adminOnly(classifyPath(file.path, { configDir })) && !reader.admin) return 'read';
	return level;
}

/**
 * Whether a reader may create or change a file at this path. An agent: only in a folder of its workspace it may edit.
 * @param known - the file or folder that is there already, whose names were no choice of an agent's (`agentPathProblem`)
 */
export function mayWritePath(reader: Reader, path: string, configDir: string, known = ''): boolean {
	const shared = adminOnly(classifyPath(path, { configDir }));
	if (reader.agent) return !shared && agentMayWrite(path, reader.agent, [known]);
	return reader.admin || !shared;
}
