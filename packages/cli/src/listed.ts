/*
	What `oxidian add` says of files that the server listed as it began and that aren't at that place here once it's done.

	→ KEY: that list is old by then: what others moved or deleted since was moved or deleted here too, by the log. Nobody is ever told to put such
	  a file back or to remove it, as they'd do so for everyone. What isn't known for certain is only said to be where it is.
*/
import { foldPath } from '@oxidian/paths';
import type { FileMeta } from '@oxidian/protocol';
import { modeFor, within, type SyncEngine } from '@oxidian/sync-client';
import type { NodeFs } from './disk';
import type { Gate } from './gate';
import type { KeepJson } from './index';

/** What is asked: the engine, what the machine leaves alone, and its disk. */
export interface Asked {
	engine: Pick<SyncEngine, 'deviceModes' | 'pathOfFile' | 'placeInVault' | 'becameOf' | 'progress'>;
	gate: Pick<Gate, 'ignored' | 'whyIgnored'>;
	fs: Pick<NodeFs, 'stat'>;
}

export interface Listed extends Pick<Required<KeepJson>, 'missing' | 'movedOrDeleted'> {
	/** By the path it was listed at, where a file is that has another one here by now; null: it's gone. */
	now: Map<string, string | null>;
	/** How many of `missing` should have come down. */
	failed: number;
}

/**
 * @param there - the files as they were listed
 * @param paths - what was asked for: a file that is at another place in it is no less there
 */
export async function whereListed({ engine, gate, fs }: Asked, there: readonly FileMeta[], paths: readonly string[]): Promise<Listed> {
	const modes = engine.deviceModes();
	const out: Listed = { missing: [], movedOrDeleted: [], now: new Map(), failed: 0 };
	const isAskedFor = (path: string) => paths.some((p) => within(path, p));

	const sayWhere = (file: FileMeta, at: string) => {
		if (foldPath(at) === foldPath(file.path)) return;
		const place = engine.placeInVault(file);
		if (place?.by === 'move') {
			const why = `It is on this machine as "${at}": it was moved there here, and ${notTaken(place.move)}`;
			(isAskedFor(at) ? out.movedOrDeleted : out.missing).push({ path: file.path, why });
			return;
		}
		out.now.set(file.path, at);
		if (!isAskedFor(at)) out.movedOrDeleted.push({ path: file.path, why: whereNow(at, place?.by) });
	};

	const notHere: FileMeta[] = [];
	for (const file of there) {
		if (modeFor(file.path, modes) === 'skip') continue;
		const at = engine.pathOfFile(file.fileId);
		// (Known here, and not on the disk: behind a link, say, where it can't be fetched to. Or being moved right now.)
		if (at !== null && (await fs.stat(at).catch(() => null))) sayWhere(file, at);
		else if (gate.ignored(file.path)) out.missing.push({ path: file.path, why: gate.whyIgnored(file.path) });
		else notHere.push(file);
	}
	if (!notHere.length) return out;

	const became = await engine.becameOf(notHere.map((file) => file.fileId));
	const problems = new Map(engine.progress.incomplete.sample.map((p) => [p.path, p.message]));
	for (const file of notHere) {
		const { here, there: inVault } = became.get(file.fileId)!;
		if (here !== null) {
			sayWhere(file, here);
			continue;
		}
		const isElsewhere = !!inVault && modeFor(inVault, modes) === 'skip';
		if (inVault === null || isElsewhere) {
			out.now.set(file.path, null);
			out.movedOrDeleted.push({ path: file.path, why: isElsewhere ? `It was moved in the vault to "${inVault}" while this ran, which this machine doesn't keep: \`oxidian add "${inVault}"\` gets it, if you want it here.` : GONE });
			continue;
		}
		out.failed++;
		out.missing.push({ path: file.path, why: problems.get(file.path) ?? 'It didn\'t come down yet; it\'s tried again on the next pass.' });
	}
	return out;
}

const GONE = 'It isn\'t in the vault any more, or not where you may see it: that changed while this ran. Nothing needs doing.';

/** What the vault has to say to a move that was made here. */
const notTaken = ({ code, why }: { code: string | null; why: string }): string =>
	code === null ? 'the vault doesn\'t have that move yet. The next `oxidian flush` sends it, or says what is in its way.' : `the vault didn't take that move. ${why}`;

function whereNow(at: string, by: 'here' | 'listed' | undefined): string {
	if (by === 'here') return `It was moved in the vault to "${at}" while this ran, and is on this machine there. Nothing needs doing.`;
	if (by === 'listed') return `It is on this machine as "${at}" still: it was moved in the vault only just now, and the next sync moves it here too. Nothing needs doing.`;
	return `It is on this machine as "${at}".`;
}
