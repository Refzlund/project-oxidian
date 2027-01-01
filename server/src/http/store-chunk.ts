import { SyncError, type Principal } from '@oxidian/protocol';
import type { RpcMethod } from '../core/rpc';
import type { Platform } from './router';
import { VaultBusy } from './vault-busy';

/** How often, and how long apart, the vault is asked again about a chunk that is just being deleted from storage. */
const TRIES = 12;
const WAIT_MS = 250;

/**
 * @description Puts a chunk into storage when the vault lacks it, then tells the vault that it's there.
 * → KEY: the vault is asked first, each time, and refuses while the same chunk is being deleted (core/clean-up.ts). That deletion could
 *   otherwise come after this put, and take what the vault was told is there: a file made of it would be lost. Once the vault says
 *   that it lacks the chunk, no deletion of it is under way, and none begins for a day.
 * @param hash - of `bytes`, checked by the caller
 * @param wait - tests pass their own
 * @throws server-error when it is still being deleted after a few seconds: whoever sent it tries again shortly
 */
export async function storeChunk(
	platform: Pick<Platform, 'blobs'>,
	vaultId: string,
	call: (name: RpcMethod, ...args: unknown[]) => Promise<unknown>,
	p: Principal,
	{ hash, bytes }: { hash: string; bytes: Uint8Array },
	wait: (ms: number) => Promise<unknown> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<void> {
	for (let tries = 1; ; tries++) {
		try {
			if (!((await call('missing', p, [hash], true)) as string[]).length) return;
			break;
		} catch (e) {
			if (!(e instanceof SyncError && e.code === 'server-error') || e instanceof VaultBusy || tries >= TRIES) throw e;
			await wait(WAIT_MS);
		}
	}
	await platform.blobs.put(`${vaultId}/${hash}`, bytes);
	await call('chunkPresent', p, hash, bytes.length);
}
