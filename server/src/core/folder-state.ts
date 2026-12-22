import { SyncError, type Claim, type FoldersState, type Principal } from '@oxidian/protocol';
import type { Reader } from './access';
import type { VaultHost, WriteKind } from './vault-host';

/*
	──────────────────────────────
	   Exact folders and claims
	──────────────────────────────
	Two things a folder can be, for work that must not be merged: EXACT, every file in it kept byte for byte (tables
	`exact_folders`), and CLAIMED, one agent machine at a time writing there (`claims`). See `FoldersState` and `Claim` in
	`protocol/agents.ts` for what each means to a device.

	→ TODO(owner, folders): the bodies. Until then nothing is exact, nothing is claimed, and nothing is refused.
*/

/** The vault's exact folders and claims. */
export class FolderState {
	constructor(private readonly host: VaultHost) {}

	/** The exact folders and claims in folders the caller may see something of. */
	state(p: Principal): FoldersState {
		this.host.people.authorize(p);
		return { exact: [], claims: [] };
	}

	/**
	 * Turns exact files on or off for a folder: an admin, or whoever owns every shared file in it. Told to every device.
	 * @throws forbidden, as above; bad-request for a folder inside the settings folder
	 */
	setExact(p: Principal, path: string, on: boolean): void {
		void [p, path, on];
		throw new SyncError('not-found');
	}

	/** Whether a path is in an exact folder, in any letter case. */
	isExact(path: string): boolean {
		void path;
		return false;
	}

	/**
	 * Takes a folder for the calling machine, or renews its claim.
	 * @throws forbidden for a folder it may not edit; claimed (detail: the `Claim` in the way) while another machine holds
	 *   it, or a folder above or below it
	 */
	claim(p: Principal, folder: string): Claim {
		void [p, folder];
		throw new SyncError('not-found');
	}

	/** Gives a claim back: the machine that holds it, or the person its workspace works for. Fine when there is none. */
	release(p: Principal, folder: string): void {
		void [p, folder];
		throw new SyncError('not-found');
	}

	/**
	 * Asked before every write, by every route (`Files.beforeWrite`, and the vault's live edits).
	 * @param device - the caller's device or machine id, null for a change the server makes itself
	 * @throws claimed, when another machine holds the folder and the caller is an agent (people always may); bad-request
	 *   for a live note made in an exact folder (`note`): the device then learns the folder is exact and sends the file whole
	 */
	beforeWrite(reader: Reader, device: string | null, path: string, kind: WriteKind): void {
		void [reader, device, path, kind];
	}

	/** A person renamed a folder: exact folders and claims at or below it follow (sent before the renames of its files). */
	folderMoved(from: string, to: string): void {
		void [from, to];
	}

	/** An agent's machine was heard from: its claims last from now (written at most once a minute). */
	heard(device: string): void {
		void device;
	}
}
