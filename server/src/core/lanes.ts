import { SyncError, type Lane, type LaneDiff, type LaneMergeRequest, type LaneMergeResult, type LaneOpenRequest, type LaneTexts, type Principal } from '@oxidian/protocol';
import type { VaultHost } from './vault-host';

/*
	──────────────────────────────
	            Lanes
	──────────────────────────────
	A lane is a folder of ordinary files standing for changes to a base folder (`Lane` in `protocol/agents.ts`). What this
	keeps beside them is what each file was taken from: `lane_files` (the base file, its version and content hash, or that
	the lane removes it) and, for a note up to 1 MB, its text then (`lane_texts`, in parts), so a merge can tell the lane's
	changes from the base's. Files in the lane's folder without a row were made in the lane.

	→ KEY: a merge writes the base through `VaultHost.commit` and `setNoteText`, as the caller: an agent that may only read
	  the base gets those files back as `refused`, and its person merges them from Obsidian.

	→ TODO(owner, folders): the bodies.
*/

/** Lanes over the vault's folders. */
export class Lanes {
	constructor(private readonly host: VaultHost) {}

	/** Lanes whose base and folder the caller may see, the newest first; merged and discarded ones for 30 days. */
	list(p: Principal): Lane[] {
		this.host.people.authorize(p);
		return [];
	}

	/**
	 * Opens a lane, or answers the open one with that name on that base.
	 * @throws not-found when the caller sees nothing of the base; forbidden when it may not make files in the lane's folder;
	 *   bad-request when either folder is the other, or the base is inside a lane
	 */
	open(p: Principal, req: LaneOpenRequest): Lane {
		void [p, req];
		throw new SyncError('not-found');
	}

	/** Every file the lane changes, compared with the base as it is now. */
	diff(p: Principal, laneId: string): LaneDiff {
		void [p, laneId];
		throw new SyncError('not-found');
	}

	/** One note's three texts. */
	texts(p: Principal, laneId: string, path: string): LaneTexts {
		void [p, laneId, path];
		throw new SyncError('not-found');
	}

	/**
	 * Copies base files into the lane, or marks them removed by it. One taken before is taken again only when the lane
	 * hasn't changed it since.
	 */
	take(p: Principal, laneId: string, paths: string[], remove: boolean): LaneDiff {
		void [p, laneId, paths, remove];
		throw new SyncError('not-found');
	}

	/** Puts the lane's changes into the base, file by file; what merged leaves the lane. */
	merge(p: Principal, laneId: string, req: LaneMergeRequest): LaneMergeResult {
		void [p, laneId, req];
		throw new SyncError('not-found');
	}

	/** Closes the lane and deletes its files (kept 30 days under Recently deleted). The base is left alone. */
	discard(p: Principal, laneId: string): void {
		void [p, laneId];
		throw new SyncError('not-found');
	}
}
