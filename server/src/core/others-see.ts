import { classifyPath, scopeOf } from '@oxidian/paths';
import type { OthersSee, OthersSeeAnswer } from '@oxidian/protocol';
import type { Reader } from './access';
import type { Files } from './files';
import { inFolder } from './folder-state';
import type { People } from './people';
import type { Sharing } from './sharing';

/*
	──────────────────────────────
	  Does anybody else see it?
	──────────────────────────────
	For a program that is about to write something personal: whether anybody else in the vault sees the files at some paths, or
	would see new ones there. Never who, nor how many.

	→ KEY: a wrong no is what does harm, so there is one ground for it: the FOLDER is closed. A mark or a rule of the person's on it,
	  or on one above it, keeps everybody else out of whatever is in there, whatever a file there is called or says of itself.
	→ KEY: everybody, who may not be here yet: an invitation can be out. So being alone in the vault is no ground, nor is a rule that
	  names each of the others.
	→ GOTCHA: it went by each file's own sharing at first, and was wrong in a new way each time it was looked at: a note that is
	  Private by its own words is written over, a picture opens with the next note that shows it. Those are `unknown`.
*/

/** The most rows one question may read; what is left then is `unknown`. */
const MAX_ROWS = 10_000;

/**
 * @param paths - of files, there or not
 * @param folders - each asked about for a new file right in it
 */
export function othersSee(
	{ files, sharing, people, configDir }: { files: Files; sharing: Sharing; people: People; configDir: string },
	reader: Reader,
	paths: readonly string[],
	folders: readonly string[]
): OthersSeeAnswer {
	const others = people.others(reader.person);
	const marked = sharing.pathSettings(reader.person).flatMap((s) => (s.kind === 'folder' && s.level === 'hidden' ? [`${s.target.toLowerCase()}/`] : []));

	/** Of a new file right in a folder, by the folder alone. */
	const ofFolder = remembered((folder: string): OthersSee => {
		// Of the settings folder some files are everybody's, and some each person's own.
		if (inFolder(folder, configDir)) return 'unknown';
		// (A hidden folder at the top of the vault is its person's own, with all that is in it.)
		if (scopeOf(classifyPath(`${folder}/new`, { configDir })) === 'person') return false;
		if (marked.some((mark) => `${folder.toLowerCase()}/`.startsWith(mark))) return false;
		if (sharing.keepsAll(reader.person, folder)) return false;
		return others.some((person) => sharing.newFile(reader.person, person, { in: folder }) === 'seen') || 'unknown';
	});

	let rows = 0;
	const ofFile = (path: string): OthersSee => {
		// (The file, and at most everybody's access to it.)
		if ((rows += 1 + others.length) > MAX_ROWS) return 'unknown';
		const row = files.seenAt(reader, path);
		const byFolder = ofFolder(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
		if (!row) return byFolder;
		if (row.owner !== reader.person || sharing.readers(row).length > 1) return true;
		return byFolder === false ? false : 'unknown';
	};
	return { files: byPath(paths, ofFile), folders: byPath(folders, ofFolder) };
}

const byPath = (paths: readonly string[], says: (path: string) => OthersSee): Record<string, OthersSee> => Object.fromEntries(paths.map((path) => [path, says(path)]));

/** The same function, worked out once for each folder. */
function remembered(says: (folder: string) => OthersSee): (folder: string) => OthersSee {
	const known = new Map<string, OthersSee>();
	return (folder) => {
		const had = known.get(folder);
		if (had !== undefined) return had;
		const now = says(folder);
		known.set(folder, now);
		return now;
	};
}
