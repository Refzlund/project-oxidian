import { agentPathProblem, hiddenFromAgents } from '@oxidian/paths';
import type { AgentFolder, Level } from '@oxidian/protocol';

/** What narrows a person's access down to one of their agents' (see `AgentFolder`). */
export interface AgentScope {
	agentId: string;
	folders: readonly AgentFolder[];
	/** It may see the person's own files kept Private too. */
	includePrivate: boolean;
}

/**
 * @description What a workspace's folders say about a path: the nearest folder covering it wins, in any letter case, and
 *   a path no folder covers is hidden. Nothing here looks at the person's own access: the caller takes the stricter.
 * @example agentFolderLevel('Site/Docs/a.md', [{ path: 'Site', level: 'read' }, { path: 'Site/Docs', level: 'edit' }]) // 'edit'
 */
export function agentFolderLevel(path: string, folders: readonly AgentFolder[]): Level {
	const wanted = path.toLowerCase();
	let best: AgentFolder | null = null;
	for (const folder of folders) {
		const key = folder.path.toLowerCase();
		if (key !== '' && wanted !== key && !wanted.startsWith(key + '/')) continue;
		if (!best || folder.path.length > best.path.length) best = folder;
	}
	return best?.level ?? 'hidden';
}

/** What a workspace may see of a file by its path alone: its folders, less what no agent ever sees. */
export const agentSees = (path: string, folders: readonly AgentFolder[]): Level => (hiddenFromAgents(path) ? 'hidden' : agentFolderLevel(path, folders));

/** Whether a workspace may make, change, move or delete a file at a path, by the path alone. */
export const agentMayWrite = (path: string, folders: readonly AgentFolder[]): boolean => agentPathProblem(path) === null && agentFolderLevel(path, folders) === 'edit';
