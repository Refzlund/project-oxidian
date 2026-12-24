import { LIMITS, type AgentsGet, type OthersSee } from '@oxidian/protocol';
import type { Api } from './api';

/** A path asked about. A folder's may end in `/`. */
export interface AskedPath {
	path: string;
	/** Asked for a new file right in it. */
	folder: boolean;
}

/** Whether a file at a path would go to the server from here: the server's word is about no other. */
type Goes = (path: string) => boolean;

/**
 * @description Whether anybody else sees what is at each path, or a new file there, by the server's word now (its others-see.ts).
 *   A path missing from the answer can't be told.
 */
export async function othersSee(api: Pick<Api, 'othersSee'>, asked: readonly AskedPath[], goes: Goes): Promise<Map<string, OthersSee>> {
	const says = await answers(asked, goes, (files, folders) => api.othersSee(files, folders));
	return new Map([...says].filter(([, seen]) => typeof seen === 'boolean'));
}

/** Whether an AI access of this person gets what is at each path, or a new file there, or what keeps it back. The same way. */
export async function agentsGet(api: Pick<Api, 'othersSee'>, asked: readonly AskedPath[], goes: Goes): Promise<Map<string, AgentsGet>> {
	return answers(asked, goes, async (files, folders) => (await api.othersSee(files, folders, { agents: true })).agents);
}

/** Both at once, in one request for as many paths as it takes. */
export async function othersAndAgents(api: Pick<Api, 'othersSee'>, asked: readonly AskedPath[], goes: Goes): Promise<{ others: Map<string, OthersSee>; agents: Map<string, AgentsGet> }> {
	const says = await answers<{ seen?: OthersSee; get?: AgentsGet }>(asked, goes, async (files, folders) => {
		const answer = await api.othersSee(files, folders, { agents: true });
		const of = (kind: 'files' | 'folders', paths: string[]) => Object.fromEntries(paths.map((path) => [path, { seen: answer[kind]?.[path], get: answer.agents?.[kind]?.[path] }]));
		return { files: of('files', files), folders: of('folders', folders) };
	});
	return {
		others: new Map([...says].flatMap(([path, { seen }]) => (typeof seen === 'boolean' ? [[path, seen] as const] : []))),
		agents: new Map([...says].flatMap(([path, { get }]) => (get === undefined ? [] : [[path, get] as const])))
	};
}

/** What the server says by each path, asked for as many at a time as it takes. */
async function answers<Says>(
	asked: readonly AskedPath[],
	goes: Goes,
	ask: (files: string[], folders: string[]) => Promise<Partial<Record<'files' | 'folders', Record<string, Says>>> | undefined>
): Promise<Map<string, Says>> {
	const all = new Map<string, Says>();
	const known = asked.map(({ path, folder }) => ({ path, folder, at: path.replace(/\/$/, '') })).filter(({ at, folder }) => goes(folder ? `${at}/new` : at));
	for (let i = 0; i < known.length; i += LIMITS.filesAtBatch) {
		const some = known.slice(i, i + LIMITS.filesAtBatch);
		const of = (folder: boolean) => some.flatMap((a) => (a.folder === folder ? [a.at] : []));
		let answer: Awaited<ReturnType<typeof ask>>;
		try {
			answer = await ask(of(false), of(true));
		} catch {
			// RECOVER: out of reach, or a server from before the question. It can't be told.
			return all;
		}
		for (const { path, folder, at } of some) {
			const says = (folder ? answer?.folders : answer?.files)?.[at];
			if (says !== undefined) all.set(path, says);
		}
	}
	return all;
}
