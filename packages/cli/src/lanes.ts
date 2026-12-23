/*
	Lanes on an agent's machine. The lanes of every chat lie together, beside what they change (`lanesFolder`): so what a machine
	keeps of a folder leaves them out unless they're asked for, and no chat goes on in another's without saying that it means to.
*/
import { lanesFolder, type AgentChatLabel, type AgentFolder, type Lane } from '@oxidian/protocol';
import { within } from '@oxidian/sync-client';

const isLanesFolder = (folder: string): boolean => /(^|\/)lanes$/i.test(folder);
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The folder that holds a lane's own among those of others; the lane's own, where a person put it somewhere else. */
export const besideOthers = ({ folder }: Pick<Lane, 'folder'>): string => (isLanesFolder(parentOf(folder)) ? parentOf(folder) : folder);

/**
 * @description The folders of lanes inside a folder that is about to be kept: they stay off this machine.
 * @param files - what the vault has there
 * @param lanes - every lane that is known of
 * @param mine - the folders the workspace was given: one for lanes alone has none in it at first
 * @returns never `path` itself, nor what is in it for somebody who asks for lanes. A folder called "Lanes" with files in it that
 *   are no lane's is as any other: then each lane there is left out by itself
 */
export function lanesInside(path: string, files: readonly { path: string }[], lanes: readonly Pick<Lane, 'folder'>[], mine: readonly AgentFolder[]): string[] {
	if (files.some((f) => f.path.toLowerCase() === path.toLowerCase()) || /(^|\/)lanes(\/|$)/i.test(path)) return [];
	const places = [lanesFolder(path), ...mine.map((f) => f.path).filter(isLanesFolder), ...lanes.map(besideOthers)];
	const inside = [...new Map(places.filter((p) => p.toLowerCase() !== path.toLowerCase() && within(p, path)).map((p) => [p.toLowerCase(), p])).values()];
	return inside.flatMap((place) => {
		const own = lanes.map((l) => l.folder).filter((folder) => within(folder, place));
		// (A lane long closed isn't listed any more; its name still tells what somebody wrote in it later.)
		const plain = files.some((f) => within(f.path, place) && !own.some((folder) => within(f.path, folder)) && !/^[^/]+ [\w-]{4}\//.test(f.path.slice(place.length + 1)));
		return plain ? own : [place];
	});
}

/** Who is asking: the chat, when it's known, and the machine. */
export interface Asker {
	chat?: string;
	machine: string;
}

/** By lane, the chats that opened it on this machine or said they go on in it ('' for one that gave no id). */
export type AtWorkIn = Record<string, string[]>;

/**
 * @description Whether a lane is the asker's: they opened it, or said they go on in it. What this machine saw comes first, as the
 *   server knows only which chats shared the folder then.
 * @returns undefined when nobody knows: that it may be theirs is no reason to change it
 */
export function isTheirs(lane: Pick<Lane, 'laneId' | 'chats'>, { chat, machine }: Asker, here: AtWorkIn = {}): boolean | undefined {
	const seen = here[lane.laneId];
	if (seen) return seen.includes(chat ?? '');
	const asking = chat ?? machine;
	if (!lane.chats?.some((c) => c.id === asking)) return lane.chats?.length ? false : undefined;
	return lane.chats.length === 1 ? true : undefined;
}

function chatText({ id, kind, name, machine }: AgentChatLabel): string {
	const on = machine ? ` on ${machine}` : '';
	if (kind === 'unnamed') return `a chat${on} that didn't say which it is`;
	if (kind === 'connection') return `${name ?? 'a program'}${on}, over MCP`;
	return `chat ${name ? `"${name}" (${id})` : id}${on}`;
}

/**
 * @description The lanes a word stands for: the one with that id; or those with that name, of which the asker's own come first.
 * @returns `theirs`: the asker's among them
 */
export function lanesCalled<T extends Pick<Lane, 'laneId' | 'name' | 'chats'>>(word: string, lanes: readonly T[], asker: Asker, here: AtWorkIn): { byId: boolean; all: T[]; theirs: T[] } {
	const one = lanes.find((l) => l.laneId === word);
	const all = one ? [one] : lanes.filter((l) => l.name.toLowerCase() === word.toLowerCase());
	return { byId: !!one, all, theirs: all.filter((l) => isTheirs(l, asker, here)) };
}

/** A lane so that it can't be taken for another: its name, id and folders, and who opened it. */
export const laneInFull = (lane: Pick<Lane, 'laneId' | 'name' | 'base' | 'folder' | 'agentId' | 'by' | 'chats'>): string =>
	`"${lane.name}" (id ${lane.laneId}) changes ${lane.base}, in ${lane.folder}, opened by ${lane.agentId === null ? lane.by : (openedBy(lane) ?? 'a chat nobody knows')}`;

/** Who opened a lane, or null when it isn't known. */
export function openedBy({ chats }: Pick<Lane, 'chats'>): string | null {
	if (!chats?.length) return null;
	return chats.length === 1 ? chatText(chats[0]) : `one of these: ${chats.map(chatText).join('; ')}`;
}
