import { LIMITS, type OthersSee } from '@oxidian/protocol';
import type { Api } from './api';

/** A path asked about. A folder's may end in `/`. */
export interface AskedPath {
	path: string;
	/** Asked for a new file right in it. */
	folder: boolean;
}

/**
 * @description Whether anybody else sees what is at each path, or a new file there, by the server's word now (its others-see.ts).
 *   A path missing from the answer can't be told.
 * @param goes - whether a file at a path would go to the server from here: the server's word is about no other
 */
export async function othersSee(api: Pick<Api, 'othersSee'>, asked: readonly AskedPath[], goes: (path: string) => boolean): Promise<Map<string, OthersSee>> {
	const seen = new Map<string, OthersSee>();
	const known = asked.map(({ path, folder }) => ({ path, folder, at: path.replace(/\/$/, '') })).filter(({ at, folder }) => goes(folder ? `${at}/new` : at));
	for (let i = 0; i < known.length; i += LIMITS.filesAtBatch) {
		const some = known.slice(i, i + LIMITS.filesAtBatch);
		const of = (folder: boolean) => some.flatMap((a) => (a.folder === folder ? [a.at] : []));
		let answer: Awaited<ReturnType<Api['othersSee']>>;
		try {
			answer = await api.othersSee(of(false), of(true));
		} catch {
			// RECOVER: out of reach, or a server from before the question. It can't be told.
			return seen;
		}
		for (const { path, folder, at } of some) {
			const says = (folder ? answer.folders : answer.files)?.[at];
			if (typeof says === 'boolean') seen.set(path, says);
		}
	}
	return seen;
}
