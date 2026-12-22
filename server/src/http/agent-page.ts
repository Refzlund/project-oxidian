import type { Platform } from './router';
import { fail } from './answer';

/** The program as this server hands it out: one JavaScript file that Node and Bun run. */
export interface AgentProgram {
	code: string;
	/** SHA-256 of `code`, lower-case hex: its ETag, and what the page prints for checking a download. */
	hash: string;
}

/**
 * Where the program is: `node oxidian.mjs` after fetching it. Beside `/agent/<vault>`, whose vault names never hold a dot.
 */
export const PROGRAM_PATH = '/agent/oxidian.mjs';

/**
 * @description What is outside the API for agents, all of it public and the same for everyone: `GET /agent/oxidian.mjs`,
 *   the program (`Platform.program`), and `GET /agent/<vault>`, plain text telling an agent how to join, whether or not
 *   that vault exists.
 *   → KEY: the text is read by agents as instructions, so nothing from the request but the server's origin and the vault
 *     name (letters, digits, `-` and `_`) may be written into it.
 *   → TODO(owner, program): the bodies.
 * @returns null when the path isn't under `/agent/`
 */
export async function agentPage(request: Request, platform: Platform): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	if (!pathname.startsWith('/agent/')) return null;
	void platform;
	return fail('not-found');
}
