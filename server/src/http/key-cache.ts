import type { Principal } from '@oxidian/protocol';
import { timingSafeEqual } from './claim';

/*
	──────────────────────────────
	   Keys seen a moment ago
	──────────────────────────────
	An agent that only sends requests (MCP, the plain tools) shows its workspace key with every one. This Worker instance
	remembers for a minute who a key turned out to be, so a request costs one vault call, not two.

	→ KEY: only the SHA-256 of a key's secret is held, never the key, and only of one the vault accepted. It is compared in
	  constant time, though what an attacker could time is the hash of their own guess, which they can't steer.
	→ KEY: remembering who a caller is gives no access by itself: the vault looks the machine up on every call. An ended
	  workspace's machine is gone, and one signed in with an older key has another id than the new key's (`Agents.signIn`),
	  so "New key" and "End" hold from the next request on.
*/

/** How long a key's answer is used again: as often as a machine's "last seen" is written anyway. */
export const KEY_KEPT_MS = 60_000;
/** Workspaces remembered at once; the one remembered longest ago goes first. */
const KEYS_MAX = 1000;

interface Remembered {
	/** SHA-256 of the key's secret, lower-case hex. */
	hash: string;
	caller: Principal;
	until: number;
}

/** By vault and workspace: one entry each, so a replaced key's is overwritten. */
const remembered = new Map<string, Remembered>();

/**
 * @description Who shows this key: as remembered, or as the vault says now.
 * @param hash - SHA-256 of the key's secret
 * @param signIn - asks the vault; what it throws is passed on, and nothing is remembered
 */
export async function rememberCaller(vault: string, agentId: string, hash: string, signIn: () => Promise<Principal>, now = Date.now()): Promise<Principal> {
	const id = `${vault}/${agentId}`;
	const known = remembered.get(id);
	if (known && known.until > now && timingSafeEqual(known.hash, hash)) return known.caller;
	const caller = await signIn();
	remembered.delete(id);
	remembered.set(id, { hash, caller, until: now + KEY_KEPT_MS });
	if (remembered.size > KEYS_MAX) remembered.delete(remembered.keys().next().value!);
	return caller;
}

/** Forgets a caller the vault no longer knows. Returns whether it was remembered: asking the vault again may then help. */
export function forgetCaller(caller: Principal): boolean {
	for (const [id, known] of remembered) {
		if (known.caller.vault !== caller.vault || known.caller.device !== caller.device) continue;
		return remembered.delete(id);
	}
	return false;
}
