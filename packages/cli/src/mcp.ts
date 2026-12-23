/*
	The workspace as MCP tools over standard input and output, for an agent that starts its tools as programs: each message is
	one line, and is handed to the server's own `POST mcp`, so the tools and what is said about them are the server's.

	→ KEY: standard output holds messages and nothing else.
*/
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { CHAT_HEADER, utf8, toBase64, workspaceKey, type WorkspaceKey } from '@oxidian/protocol';
import { vaultUrl } from '@oxidian/sync-client';

/** JSON-RPC's code for what went wrong on the way rather than in the message. */
const INTERNAL = -32603;
/** The header a server names a session in, and its client from then on (MCP up to 2025-11-25). */
const SESSION = 'mcp-session-id';

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});

/** A value as a header can hold it: anything but plain ASCII in the Base64 form the specification has for it. */
const headerValue = (value: string): string => (/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !value.startsWith('=?') ? value : `=?base64?${toBase64(utf8.encode(value))}?=`);

/** The headers a message is sent with: over HTTP they repeat what it says (needed since the 2026-07-28 version). */
export function headersFor(message: Fields, version: string | null): Record<string, string> {
	const params = fieldsOf(message.params);
	const own = fieldsOf(params._meta)['io.modelcontextprotocol/protocolVersion'];
	const speaks = typeof own === 'string' ? own : version;
	return {
		'content-type': 'application/json',
		accept: 'application/json, text/event-stream',
		...(speaks ? { 'mcp-protocol-version': headerValue(speaks) } : {}),
		...(typeof message.method === 'string' ? { 'mcp-method': headerValue(message.method) } : {}),
		...(typeof params.name === 'string' ? { 'mcp-name': headerValue(params.name) } : {})
	};
}

/**
 * @description Answers MCP messages until standard input ends.
 * @param target - the server, the vault and the key; and the chat this was started for, when that is known (`chatId`)
 */
export async function serveMcp(target: { server: string; vault: string; key: WorkspaceKey; chat?: string }, input: Readable, output: Writable, fetcher: (url: string, init: RequestInit) => Promise<Response>): Promise<void> {
	const url = vaultUrl(target.server, target.vault, 'mcp');
	const authorization = `Bearer ${workspaceKey(target.key)}`;
	/** The version agreed at `initialize`, which every later message names. */
	let version: string | null = null;
	/** The session the server gave out at `initialize`: by it, it tells the requests of one chat that gave no id. */
	let session: string | null = null;
	// Whoever started this went away while an answer was on its way to them: standard input ends too then, and so does this.
	output.on('error', (e: NodeJS.ErrnoException) => {
		if (e.code !== 'EPIPE') throw e;
	});
	const say = (message: object) => output.write(`${JSON.stringify(message)}\n`);

	const one = async (line: string): Promise<void> => {
		let message: Fields = {};
		try {
			message = fieldsOf(JSON.parse(line));
		} catch {
			// The server says what is wrong with it, in its own words.
		}
		const problem = (text: string) => ('id' in message ? say({ jsonrpc: '2.0', id: message.id, error: { code: INTERNAL, message: text } }) : undefined);
		let answer: Response;
		try {
			answer = await fetcher(url, { method: 'POST', headers: { ...headersFor(message, version), ...(target.chat ? { [CHAT_HEADER]: target.chat } : {}), ...(session ? { [SESSION]: session } : {}), authorization }, body: line });
		} catch {
			return void problem(`The server ${target.server} couldn't be reached. Try again in a moment.`);
		}
		if (answer.status === 202) return;
		const body = fieldsOf(await answer.json().catch(() => null));
		if (body.jsonrpc !== '2.0') return void problem(typeof body.message === 'string' ? body.message : answer.status === 404 ? 'This server has no tools for agents: it must be updated, or the vault\'s name is wrong.' : `The server answered ${answer.status}. Try again in a moment.`);
		if (message.method === 'initialize') {
			const agreed = fieldsOf(body.result).protocolVersion;
			if (typeof agreed === 'string') version = agreed;
			session = answer.headers.get(SESSION);
		}
		say(body);
	};

	const running = new Set<Promise<void>>();
	for await (const line of createInterface({ input, crlfDelay: Infinity })) {
		if (!line.trim()) continue;
		const at = one(line).finally(() => running.delete(at));
		running.add(at);
		// What comes after `initialize` depends on its answer; the rest may cross.
		if (version === null) await at;
	}
	await Promise.all(running);
}
