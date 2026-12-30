/*
	What `oxidian add` says of files that aren't here where the server listed them as it began.

	→ KEY: that list is old by then: what others moved or deleted since was moved or deleted here too, by the log. Nobody is ever told to put such
	  a file back or to remove it, as they'd do so for everyone. What isn't known for certain is only said to be where it is.
	→ KEY: what is said of a path is so of the path, and not of the file alone that had it: others may have made another one there since.
	→ KEY: it's done well only when all that the vault has now below what was asked for is here. What was deleted there is nothing missing.
*/
import { foldPath } from '@oxidian/paths';
import type { FileMeta } from '@oxidian/protocol';
import { modeFor, within, type SyncEngine } from '@oxidian/sync-client';
import type { NodeFs } from './disk';
import type { Gate } from './gate';
import type { KeepJson } from './index';

/** What is asked: the engine, what the machine leaves alone, and its disk. */
export interface Asked {
	engine: Pick<SyncEngine, 'deviceModes' | 'pathOfFile' | 'fileIdOf' | 'placeInVault' | 'becameOf' | 'notBrought' | 'onDevice' | 'betweenSteps' | 'progress'>;
	gate: Pick<Gate, 'ignored' | 'whyIgnored'>;
	fs: Pick<NodeFs, 'stat'>;
}

export interface Listed extends Pick<Required<KeepJson>, 'downloaded' | 'missing' | 'movedOrDeleted'> {
	/** How many of `missing` should have come down. */
	failed: number;
	/** Of what was asked for, a path that this workspace may see nothing at any more. */
	closed: string[];
}

/**
 * @param there - the files as they were listed
 * @param paths - what was asked for: a file that is at another place in it is no less there
 * @param downloaded - the paths of what came down, by their names then
 */
export function whereListed({ engine, gate, fs }: Asked, there: readonly FileMeta[], paths: readonly string[], downloaded: readonly string[]): Promise<Listed> {
	return engine.betweenSteps(async (readOn) => {
		const modes = engine.deviceModes();
		const listed = there.filter((file) => modeFor(file.path, modes) !== 'skip');
		const isAskedFor = (path: string) => paths.some((p) => within(path, p));
		// (Known here, and not on the disk: behind a link, say, where it can't be fetched to.)
		const isOnDisk = async (path: string | null) => path !== null && !!(await fs.stat(path).catch(() => null));
		const placeOf = async ({ fileId }: Pick<FileMeta, 'fileId'>) => {
			const at = engine.pathOfFile(fileId);
			return (await isOnDisk(at)) ? at : null;
		};
		/** Whether another file is at the path of one that isn't there any more. */
		const isMadeAnew = async ({ fileId, path }: FileMeta) => {
			const id = engine.fileIdOf(path);
			return id !== null && id !== fileId && (await isOnDisk(path));
		};
		const isSettled = async (file: FileMeta) => {
			const at = await placeOf(file);
			if (at === null) return !!gate.ignored(file.path);
			return foldPath(at) === foldPath(file.path) || !!(await engine.placeInVault(file))?.isSure;
		};

		// The log is read on only when something isn't as it was listed, and nothing here says why.
		for (const file of listed) {
			if (await isSettled(file)) continue;
			await readOn();
			break;
		}

		const out: Listed = { downloaded: [], missing: [], movedOrDeleted: [], failed: 0, closed: [] };
		const [gone, came] = [new Set<string>(), new Set<string>()];
		const problems = new Map(engine.progress.incomplete.sample.map((p) => [p.path, p.message]));
		const didntCome = (path: string, why = problems.get(path) ?? 'It didn\'t come down yet; it\'s tried again on the next pass.') => {
			out.failed++;
			out.missing.push({ path, why });
		};
		const hadCome = new Set(downloaded);
		const isElsewhere: FileMeta[] = [];
		const notHere: FileMeta[] = [];
		for (const file of listed) {
			const at = await placeOf(file);
			if (at === file.path) continue;
			gone.add(file.path);
			if (at !== null) {
				isElsewhere.push(file);
				if (hadCome.has(file.path)) came.add(at);
			} else if (gate.ignored(file.path)) out.missing.push({ path: file.path, why: gate.whyIgnored(file.path) });
			else notHere.push(file);
		}
		const anew = new Set<FileMeta>();
		const placesNow = new Set(isElsewhere.map((file) => engine.pathOfFile(file.fileId)));
		for (const file of [...isElsewhere, ...notHere])
			if (await isMadeAnew(file)) {
				anew.add(file);
				// (One that was listed too, and had another name then, is counted by that.)
				if (!placesNow.has(file.path)) came.add(file.path);
			}

		// What others made there since, and that couldn't be brought.
		const wasListed = new Set(there.map(({ fileId }) => fileId));
		for (const file of engine.notBrought()) {
			if (wasListed.has(file.fileId) || !isAskedFor(file.path) || modeFor(file.path, modes) === 'skip' || gate.ignored(file.path) || (await placeOf(file)) !== null) continue;
			didntCome(file.path);
			for (const other of listed) if (other.path === file.path) anew.add(other);
		}

		const whole = await renamedWhole(paths, listed, isElsewhere, notHere, { engine, modeOf: (path) => modeFor(path, modes) });
		for (const { path, to } of whole) out.movedOrDeleted.push({ path, why: `Its files were moved in the vault to "${to}" while this ran, and are on this machine there. What others put there later isn't fetched, unless you keep that folder too: \`oxidian add "${to}"\`.` });
		for (const file of isElsewhere) {
			const at = engine.pathOfFile(file.fileId)!;
			if (foldPath(at) === foldPath(file.path)) continue;
			const place = await engine.placeInVault(file);
			if (place?.by === 'move') {
				const why = `It is on this machine as "${at}": it was moved there here, and ${place.isSent ? `the vault didn't take that move. ${place.why}` : 'the vault doesn\'t have that move yet. The next `oxidian flush` sends it, or says what is in its way.'}`;
				(isAskedFor(at) ? out.movedOrDeleted : out.missing).push({ path: file.path, why });
			} else if (!isAskedFor(at) && !anew.has(file) && !whole.some(({ path }) => within(file.path, path))) out.movedOrDeleted.push({ path: file.path, why: whereNow(at, place?.by) });
		}

		const unknown = notHere.filter((file) => !anew.has(file) && engine.pathOfFile(file.fileId) === null);
		const became = unknown.length ? await engine.becameOf(unknown.map(({ fileId }) => fileId)) : new Map<string, never>();
		for (const file of notHere) {
			if (anew.has(file)) continue;
			const now = became.get(file.fileId);
			if (now === undefined) didntCome(file.path);
			else if (typeof now === 'string') out.movedOrDeleted.push({ path: file.path, why: GONE[now] });
			else if (modeFor(now.path, modes) === 'skip') didntCome(file.path, `It was moved in the vault to "${now.path}" while this ran, which this machine doesn't keep: \`oxidian add "${now.path}"\` gets it.`);
			else didntCome(now.path);
		}
		out.downloaded = [...new Set([...downloaded.filter((path) => !gone.has(path)), ...came])].sort();
		const isClosed = new Set(unknown.filter(({ fileId }) => became.get(fileId) === 'closed'));
		out.closed = paths.filter((path) => {
			const files = isClosed.size ? listed.filter((file) => within(file.path, path)) : [];
			return files.some((file) => isClosed.has(file)) && files.every((file) => typeof became.get(file.fileId) === 'string') && !engine.onDevice(path).files;
		});
		return out;
	});
}

/**
 * Of the folders asked for, those whose files were all moved in the vault to one place as they are, with where to, unless what is there is kept anyway.
 * → GOTCHA: whether the folder was renamed, or its files were put into another that was there already, can't be told from here, and isn't said.
 */
async function renamedWhole(
	paths: readonly string[],
	listed: readonly FileMeta[],
	isElsewhere: readonly FileMeta[],
	notHere: readonly FileMeta[],
	{ engine, modeOf }: { engine: Asked['engine']; modeOf: (path: string) => string }
): Promise<{ path: string; to: string }[]> {
	const out: { path: string; to: string }[] = [];
	for (const path of paths) {
		const moved = isElsewhere.filter((file) => file.path.startsWith(`${path}/`));
		if (!moved.length || engine.onDevice(path).files) continue;
		if (listed.some((file) => within(file.path, path) && !moved.includes(file) && !notHere.includes(file))) continue;
		const [first] = moved;
		const rest = first.path.slice(path.length);
		const at = engine.pathOfFile(first.fileId)!;
		const to = at.slice(0, at.length - rest.length);
		if (!to || modeOf(to) !== 'skip' || !moved.every((file) => engine.pathOfFile(file.fileId) === to + file.path.slice(path.length))) continue;
		if ((await Promise.all(moved.map((file) => engine.placeInVault(file)))).some((place) => place?.by !== 'here')) continue;
		out.push({ path, to });
	}
	return out;
}

/** (A file that others only just made is kept from this workspace for a moment.) */
const MADE_SINCE = 'Before you make one of that name, look with `oxidian ls` whether others did.';
const GONE = {
	deleted: `The file that was there was deleted in the vault while this ran. ${MADE_SINCE}`,
	closed: `You may not see the file that was there any more: that changed while this ran. ${MADE_SINCE}`,
	gone: `The file that was there was deleted in the vault while this ran, or you may not see it any more. ${MADE_SINCE}`
};

function whereNow(at: string, by: 'here' | 'listed' | undefined): string {
	if (by === 'here') return `It was moved in the vault to "${at}" while this ran, and is on this machine there. Nothing needs doing.`;
	if (by === 'listed') return `It is on this machine as "${at}" still: it was moved in the vault only just now, and the next sync moves it here too. Nothing needs doing.`;
	return `It is on this machine as "${at}".`;
}
