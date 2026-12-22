import type { FileMeta } from '@oxidian/protocol';
import type { TreeRecord } from './tree';

/**
 * The disk's side of one file. `chunks`: the chunk hashes, when the file was read to work out `hash` (so an upload
 * that follows needn't read it a further time to ask which chunks the server lacks).
 */
export type DiskState = { exists: false } | { exists: true; hash: string; size: number; mtime: number; chunks?: string[] };

/**
 * What to do with one file, from three facts: the last agreed state, the disk now, and the server now.
 * Pure: the executor checks the same facts again just before acting.
 */
export type Step =
	| { do: 'none' }
	/** Upload the disk's content (a new file when there's no record). */
	| { do: 'upload' }
	/** Upload the disk's content as a new file: the server's copy was deleted while this one was edited. */
	| { do: 'upload-new' }
	| { do: 'download' }
	| { do: 'delete-remote' }
	| { do: 'delete-local' }
	/** Both sides deleted it, or both have the same content: just record the server's state. */
	| { do: 'forget' }
	| { do: 'record' }
	/** Both changed differently: merge text, or keep a conflict copy. */
	| { do: 'conflict' };

export function plan(tree: TreeRecord | undefined, disk: DiskState, remote: FileMeta | null): Step {
	const localChanged = tree ? !disk.exists || disk.hash !== tree.hash : disk.exists;
	const remoteChanged = remote ? !tree || remote.version !== tree.version || remote.fileId !== tree.fileId : !!tree;
	const remoteGone = !remote || remote.deleted;

	if (!localChanged && !remoteChanged) return { do: 'none' };
	if (!localChanged) {
		if (remoteGone) return tree ? { do: 'delete-local' } : { do: 'none' };
		// A rename or a hand-over moves the version on without new content: nothing to download.
		return tree && remote!.hash === tree.hash && remote!.fileId === tree.fileId ? { do: 'record' } : { do: 'download' };
	}
	if (!remoteChanged) return disk.exists ? { do: 'upload' } : { do: 'delete-remote' };
	if (remoteGone) return disk.exists ? { do: 'upload-new' } : { do: 'forget' };
	if (!disk.exists) return { do: 'download' };
	if (disk.hash === remote!.hash) return { do: 'record' };
	return { do: 'conflict' };
}

/** The safety brake: a scan that would delete too much of the vault at once stops and asks first. `max`: whatever the share. */
export function brakeTripped(deletes: number, tracked: number, share: number, min: number, max = Infinity): boolean {
	return deletes > max || (deletes >= min && deletes > tracked * share);
}
