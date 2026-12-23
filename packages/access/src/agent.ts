import { agentPathProblem, foldPath, foldPathWidely, hiddenFromAgents } from '@oxidian/paths';
import { stricter, type AgentFolder, type Level } from '@oxidian/protocol';

/** What of a vault an agent was given. */
export interface AgentReach {
	folders: readonly AgentFolder[];
	/** The hidden folders its person chose (`Agent.hidden`). They give nothing by themselves: `folders` says how far it goes in one. */
	hidden: readonly string[];
}

/** What narrows a person's access down to one of their agents' (see `AgentFolder`). */
export interface AgentScope extends AgentReach {
	agentId: string;
	/** It may see the person's own files kept Private too. */
	includePrivate: boolean;
}

/**
 * @description What a workspace's folders say about a path: the nearest folder covering it wins, in any letter case and
 *   however its accents are stored, and a path no folder covers is hidden. Nothing here looks at the person's own access:
 *   the caller takes the stricter.
 * → KEY: asked twice, the stricter answer standing: by names that are the same on every computer, and by names that are the
 *   same on some (`foldPathWidely`). There a folder kept from it could be written to by a letter that only looks different;
 *   and by the second alone, a folder it was given would open another whose name merely folds to it.
 * @example agentFolderLevel('Site/Docs/a.md', [{ path: 'Site', level: 'read' }, { path: 'Site/Docs', level: 'edit' }]) // 'edit'
 */
export const agentFolderLevel = (path: string, folders: readonly AgentFolder[]): Level => stricter(nearestLevel(path, folders, foldPath), nearestLevel(path, folders, foldPathWidely));

function nearestLevel(path: string, folders: readonly AgentFolder[], fold: (path: string) => string): Level {
	const wanted = fold(path);
	let best: { key: string; level: Level } | null = null;
	for (const folder of folders) {
		const key = fold(folder.path);
		if (key !== '' && wanted !== key && !wanted.startsWith(key + '/')) continue;
		if (!best || key.length > best.key.length) best = { key, level: folder.level };
	}
	return best?.level ?? 'hidden';
}

/** What a workspace may see of a file by its path alone: its folders, less what is hidden and wasn't chosen, or holds logins. */
export const agentSees = (path: string, { folders, hidden }: AgentReach): Level => (hiddenFromAgents(path, hidden) ? 'hidden' : agentFolderLevel(path, folders));

/** What a workspace may do in a folder. (`agentSees` asks about files: a folder may be called `old.pem`.) */
export const agentReaches = (folder: string, { folders, hidden }: AgentReach): Level => (hiddenFromAgents(`${folder}/x`, hidden) ? 'hidden' : agentFolderLevel(folder, folders));

/**
 * Whether a workspace may make, change, move or delete a file at a path, by the path alone.
 * @param known - what is there already besides the folders it was given (`agentPathProblem`)
 */
export const agentMayWrite = (path: string, { folders, hidden }: AgentReach, known: readonly string[] = []): boolean =>
	agentPathProblem(path, [...known, ...folders.map((f) => f.path)], hidden) === null && agentFolderLevel(path, folders) === 'edit';
