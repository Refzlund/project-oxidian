import { VaultBusy } from '../http/vault-busy';
import { fewLines, type Line } from './few-lines';

/*
	──────────────────────────────
	   Calls into a vault's object
	──────────────────────────────
	A vault is one Durable Object, and works off one call after the other. When too many wait, Cloudflare refuses those that come, and when
	the object starts anew, as after an update of the server, those under way fail: `overloaded` and `retryable` on the error say so.
	https://developers.cloudflare.com/durable-objects/best-practices/error-handling/

	→ KEY: what passes is answered `server-error`, as every client has it: it tries again a while later. Any other failure is taken by them
	  for a refusal of just that request: a file set aside, a command that ended.
	→ KEY: only what surely passes. A call that fails each time it is made, as one that computes for too long or needs too much memory
	  would, must not be one that a client asks for again and again before it goes on with the rest.
*/

/**
 * What Cloudflare says, where the error came without its marks. (The last one: of an account whose objects are asked for too often.)
 * https://developers.cloudflare.com/durable-objects/observability/troubleshooting/
 */
const PASSING = /\bis overloaded\b|\breset because its code was updated\b|\bnetwork connection lost\b|\bplease back off and try again later\b/i;

/** What a call may do each time it is made. Cloudflare marks these `overloaded` too. */
const AGAIN_EACH_TIME = /\bexceeded its (memory|cpu time) limit\b/i;

/** Whether the object, or the way to it, failed for a reason that will be gone in a while. */
export function isPassing(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	const { retryable, overloaded, message } = error as { retryable?: unknown; overloaded?: unknown; message?: unknown };
	if (typeof message === 'string' && AGAIN_EACH_TIME.test(message)) return false;
	return retryable === true || overloaded === true || (typeof message === 'string' && PASSING.test(message));
}

/**
 * @description Makes a call into a vault's object, and says of a failure that passes that it does.
 * @param say - writes a line in the server's log
 * @throws VaultBusy (`server-error`) for one that passes; anything else as it came
 */
export async function askVault<T>(call: () => Promise<T>, say: Line = failed): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (!isPassing(error)) throw error;
		// REPORT: the client tries again; that it had to is for whoever looks after the server.
		say(`[oxidian-server] the vault's object took no call for a moment: ${(error as Error).message}`);
		throw new VaultBusy();
	}
}

const failed = fewLines((line) => console.error(line));
