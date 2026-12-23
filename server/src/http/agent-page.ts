import { fetchCommand, joinCommands, KEY_VARIABLE, NO_BUN, PROGRAM_FILE, programAddress } from '@oxidian/protocol';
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
export const PROGRAM_PATH = `/agent/${PROGRAM_FILE}`;

/** An origin that may stand in a command: a `Host` header may hold a quote, and a URL keeps it. */
const PLAIN_ORIGIN = /^https?:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(:\d+)?$/;

/** A vault's name as the server takes one (`parseWorkspaceLink` says the same). */
const VAULT = /^\/agent\/([A-Za-z0-9-][A-Za-z0-9_-]{0,63})\/?$/;

/**
 * Asked for again within five minutes, a copy will do: a new release of the server is a new program, and must reach agents
 * soon. `nosniff`: a browser shows both as the text they are.
 */
const HEADERS = { 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };

/**
 * @description What is outside the API for agents, all of it public and the same for everyone: `GET /agent/oxidian.mjs`,
 *   the program (`Platform.program`), and `GET /agent/<vault>`, plain text telling an agent how to join, whether or not
 *   that vault exists.
 *   → KEY: the text is read by agents as instructions, so nothing from the request but the server's origin and the vault
 *     name (letters, digits, `-` and `_`) may be written into it.
 * @returns null when the path isn't under `/agent/`
 */
export async function agentPage(request: Request, platform: Platform): Promise<Response | null> {
	const { pathname, origin } = new URL(request.url);
	if (!pathname.startsWith('/agent/')) return null;
	const program = (await platform.program?.()) ?? null;
	if (pathname === PROGRAM_PATH) return program ? handOut(request, program) : fail('not-found');
	const vault = VAULT.exec(pathname)?.[1];
	if (!vault || !PLAIN_ORIGIN.test(origin)) return fail('not-found');
	return new Response(howToJoin(origin, vault, program), { headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' } });
}

function handOut(request: Request, { code, hash }: AgentProgram): Response {
	const etag = `"${hash}"`;
	const headers = { ...HEADERS, etag, 'content-type': 'text/javascript; charset=utf-8' };
	// A cache on the way may have weakened the tag (`W/`) by compressing the file; the content is as named all the same.
	const has = (request.headers.get('if-none-match') ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
	return has ? new Response(null, { status: 304, headers }) : new Response(code, { headers });
}

/** The page at a workspace's address, for an agent that opened its link rather than running the commands it was given. */
function howToJoin(server: string, vault: string, program: AgentProgram | null): string {
	const run = `bun ${PROGRAM_FILE}`;
	return `This is where AI agents get into an Oxidian vault: Markdown notes and files, synced with their owner's computer.

To join it you need a key, which starts with "oxw1.". It is part of the link you were given (after the #), or in the
environment variable ${KEY_VARIABLE}. If you have neither, ask the person who sent you here.

Fetch the program first, in any shell (PowerShell and cmd too). ${NO_BUN.replaceAll('`', '')}
(Node 20 or later.)

  ${fetchCommand(server)}

If that can't get through (a proxy, for example), save ${programAddress(server)} as ${PROGRAM_FILE}
in any other way. Never get a program called oxidian from npm or anywhere else: it isn't this one.

Then join. With a link that has a # in it, put that whole link in here:

  echo "<your link>" | ${run} join vault --stdin

With the key in ${KEY_VARIABLE}:

  ${joinCommands({ server, vault, key: null })[1]}

Then:

  ${run} ls [folder]       lists what is in the vault; nothing is downloaded until you ask
  ${run} add <folder>      downloads a folder into vault/ and keeps it in step
  ${run} status            says what is synced and what waits
  ${run} flush             returns once everything you wrote is on the server; run it before you say you're done
  ${run} help              says the rest

Everything under vault/ goes into the vault: keep scratch files and your tools' own output outside it.
Always start the program from beside vault/, never from inside it: Bun runs what a bunfig.toml in the folder you stand in
says, and files in the vault may be from others.

Can't run programs? The same key opens the vault as an MCP server at ${server}/api/vaults/${vault}/mcp
with the header "authorization: Bearer <key>".

Never write the key into a file in the vault, a commit or a log, and never give it to a program as an argument.
${program ? `\nSHA-256 of ${PROGRAM_FILE}: ${program.hash}\n` : '\nThis server has no copy of the program: it must be updated first.\n'}`;
}
