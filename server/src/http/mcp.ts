import { AGENT_TOOLS, randomId, statusFor, SyncError, type AgentTool, type AgentToolAnswers, type Principal } from '@oxidian/protocol';
import { SERVER_VERSION } from '../version';
import { mcpSession, toolCaller, withChat, type McpClient, type VaultRequest } from './agents';
import { adviceFor, countRequest, runAgentTool, toolArguments, withAbout } from './agent-tools';
import { FROM_THE_VAULT, TOOL_LIST, TOOLS_ABOUT } from './agent-tool-list';
import { json, NO_STORE } from './answer';
import { bodyText } from './body';

/*
	──────────────────────────────
	   The vault as an MCP server
	──────────────────────────────
	Model Context Protocol over streamable HTTP (modelcontextprotocol.io/specification), written out here rather than taken
	from its SDK, which would be most of the Worker. One JSON-RPC message per `POST mcp`, one JSON answer; the server never
	speaks first, so there are no streams, and it keeps nothing between messages.

	Two shapes of the protocol are in use, and a request says which it is by what it carries:
	- since 2026-07-28 every request stands alone: its `_meta` names the version and the client's abilities, and the headers
	  `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` repeat what the body says;
	- before it, a client opens with `initialize`, and may leave the version header out. The answer gives it an `Mcp-Session-Id`,
	  which it sends back each time, only to tell its chat from others (`mcpSession`): none is checked, and a request without one
	  is as good. In the newer shape there are none, and the header is ignored.

	→ KEY: the key is in the `authorization` header alone, checked before the message is read. Nothing the client sent is
	  repeated in an error (a key put in the wrong place would come back, and be logged), but for the JSON-RPC id, which has
	  to be, and the version asked for, when it's shaped like one.
	→ NOTE: a request to 2025-03-26 is not answered: that version alone makes a server take several messages at once.
*/

/** Versions where every request stands alone, newest first. */
const MODERN: readonly string[] = ['2026-07-28'];
/** Versions that open with `initialize`, newest first. */
const HANDSHAKE: readonly string[] = ['2025-11-25', '2025-06-18'];

const META = 'io.modelcontextprotocol/';
/** The tools and what is said about them change only with the server's version. */
const LISTS_FRESH_MS = 3_600_000;

const SERVER_INFO = { name: 'oxidian', title: 'Oxidian vault', version: SERVER_VERSION };

/** JSON-RPC's own error codes, and those the specification adds. */
const PARSE = -32700;
const INVALID_REQUEST = -32600;
const NO_METHOD = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

/** Runs one tool for one message, whose client is known (`RunTool`). */
type CallTool = (tool: AgentTool, input: unknown) => Promise<object>;

/** What to send back: `body` null for a notification taken. */
export interface McpAnswer {
	status: number;
	body: object | null;
	/** The session id a client that opened with `initialize` is given. */
	session?: string;
}

/** Runs one tool for the caller; throws its refusal. `client`: what the message says of the chat it's from. */
type RunTool = (tool: AgentTool, input: unknown, client: McpClient) => Promise<object>;

/** `POST mcp`, and why every other method and origin is refused. See the banner. */
export async function mcp(r: VaultRequest): Promise<Response> {
	const origin = r.request.headers.get('origin');
	if (origin !== null && !isOwnOrigin(origin, r.url)) return refuse(403, 'forbidden', 'Web pages can\'t use this address.');
	if (r.method !== 'POST') return refuse(405, 'bad-request', 'Send messages with POST.', { allow: 'POST' });

	let caller: Principal | null = null;
	// That a workspace has ended is told in a tool's own answer, where the agent reads it.
	let stopped: SyncError | null = null;
	try {
		caller = await toolCaller(r);
	} catch (e) {
		if (!(e instanceof SyncError)) throw e;
		if (e.code === 'agent-ended') stopped = e;
		else if (e.code !== 'unauthorized') return refuse(statusFor(e.code), e.code, adviceFor(e, 'read'));
	}
	if (!caller && !stopped) return signIn();

	/** RECOVER: that the access has ended meanwhile is told in a tool's own answer, where the agent reads it. */
	const toldByTools = (e: unknown): void => {
		if (!(e instanceof SyncError) || e.code !== 'agent-ended') throw e;
	};
	// A tool that ran was counted by the vault. Anything else is counted here, but for the calls of one whose access has ended.
	let counted = false;
	const run: RunTool = async (tool, input, client) => {
		if (stopped || !caller) throw stopped ?? new SyncError('unauthorized');
		const args = toolArguments(tool, input);
		counted = true;
		return withAbout(tool, await runAgentTool(r, withChat(caller, r.request, client), tool, args));
	};
	try {
		const text = await bodyText(r.request);
		const answer = text === null ? null : await answerMessage(text, r.request.headers, run);
		if (caller && !counted) await countRequest(r, withChat(caller, r.request, { session: r.request.headers.get('mcp-session-id') })).catch(toldByTools);
		if (!answer) return refuse(413, 'too-large', 'That message is too large.');
		const response = noStore(answer.body === null ? new Response(null, { status: answer.status }) : json(answer.body, answer.status));
		if (answer.session) response.headers.set('mcp-session-id', answer.session);
		return response;
	} catch (e) {
		if (!(e instanceof SyncError)) throw e;
		// The key stopped being right while the message was read; anything else is why the request may not be made at all.
		return e.code === 'unauthorized' ? signIn() : refuse(statusFor(e.code), e.code, adviceFor(e, 'read'));
	}
}

/**
 * Whether a browser's `Origin` is the server's own. Anything that isn't a browser sends none. The specification asks for
 * this against pages that reach a local server through a name of their own; here the key is needed all the same.
 */
export function isOwnOrigin(origin: string, own: URL): boolean {
	try {
		return new URL(origin).host === own.host;
	} catch {
		// RECOVER: `null` (a page without an origin) or no URL at all: not ours.
		return false;
	}
}

const signIn = (): Response => refuse(401, 'unauthorized', "Send the key you were given in the header `authorization: Bearer <key>`. If you did, it isn't right any more: ask for a new one.", { 'www-authenticate': 'Bearer' });

function refuse(status: number, error: string, message: string, headers: Record<string, string> = {}): Response {
	const response = noStore(json({ error, message }, status));
	for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
	return response;
}

function noStore(response: Response): Response {
	for (const [name, value] of Object.entries(NO_STORE)) response.headers.set(name, value);
	return response;
}

// ── One message ──

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const failure = (status: number, id: unknown, code: number, message: string, data?: object): McpAnswer => ({
	status,
	body: { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data ? { data } : {}) } }
});

/**
 * @description Answers one JSON-RPC message from a caller whose key was right.
 * @param text - the request's body
 * @param headers - the request's headers, which a request that stands alone must repeat its message in
 * @param run - runs a tool; a `SyncError` it throws becomes the tool's own answer, but for `unauthorized`
 * @throws unauthorized, for the caller to answer over HTTP
 */
export async function answerMessage(text: string, headers: Headers, run: RunTool): Promise<McpAnswer> {
	let message: unknown;
	try {
		message = JSON.parse(text);
	} catch {
		// RECOVER: answered as JSON-RPC asks. The parser's own message isn't passed on: it quotes the text.
		return failure(400, undefined, PARSE, 'That isn\'t JSON.');
	}
	if (Array.isArray(message)) return failure(400, undefined, INVALID_REQUEST, 'Send one message at a time, not a list.');
	if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return failure(400, undefined, INVALID_REQUEST, 'That isn\'t a JSON-RPC 2.0 request or notification.');
	const { id, method, params = {} } = message;
	// A notification has no id and gets no answer. None of them changes anything here.
	if (!Object.hasOwn(message, 'id')) return { status: 202, body: null };
	if (typeof id !== 'string' && !Number.isInteger(id)) return failure(400, undefined, INVALID_REQUEST, 'A request\'s id is a string or a whole number.');
	if (!isObject(params)) return failure(400, id, INVALID_PARAMS, '`params` must be an object.');

	const era = eraOf(id, method, params, headers);
	if (typeof era !== 'string') return era;
	if (era === 'handshake') return answerHandshake(id, method, params, (tool, input) => run(tool, input, { session: headers.get('mcp-session-id') }));
	const meta = params._meta as Fields;
	return answerModern(id, method, params, (tool, input) => run(tool, input, { name: calledItself(meta[`${META}clientInfo`]) }));
}

/** Which shape of the protocol a request has, or its refusal when its version, `_meta` and headers don't agree. */
function eraOf(id: unknown, method: string, params: Fields, headers: Headers): 'modern' | 'handshake' | McpAnswer {
	const inHeader = headers.get('mcp-protocol-version');
	const meta = isObject(params._meta) ? params._meta : {};
	const inBody = meta[`${META}protocolVersion`];
	const unsupported = (requested: string) =>
		failure(400, id, UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: [...MODERN, ...HANDSHAKE], requested: /^[\w.-]{1,32}$/.test(requested) ? requested : '' });

	if (inBody === undefined) {
		if (inHeader === null || HANDSHAKE.includes(inHeader)) return 'handshake';
		return MODERN.includes(inHeader) ? failure(400, id, INVALID_PARAMS, `\`params._meta\` must hold \`${META}protocolVersion\` and \`${META}clientCapabilities\`.`) : unsupported(inHeader);
	}
	if (typeof inBody !== 'string') return failure(400, id, INVALID_PARAMS, `\`${META}protocolVersion\` must be a string.`);
	const mismatch = (header: string) => failure(400, id, HEADER_MISMATCH, `Header mismatch: \`${header}\` is missing or doesn't say what the body says.`);
	if (inHeader !== inBody) return mismatch('MCP-Protocol-Version');
	if (HANDSHAKE.includes(inBody)) return 'handshake';
	if (!MODERN.includes(inBody)) return unsupported(inBody);
	if (!isObject(meta[`${META}clientCapabilities`])) return failure(400, id, INVALID_PARAMS, `\`params._meta\` must hold \`${META}clientCapabilities\`.`);
	if (headers.get('mcp-method') !== method) return mismatch('Mcp-Method');
	if (method === 'tools/call' && headerText(headers.get('mcp-name')) !== params.name) return mismatch('Mcp-Name');
	return 'modern';
}

/** What a client calls itself, for people if it can (`title`): said by it, and never checked. */
const calledItself = (info: unknown): unknown => (isObject(info) ? (info.title ?? info.name) : undefined);

/** A header's value, taken out of the Base64 form the specification has for what a header can't hold; null when it's absent or broken. */
function headerText(value: string | null): string | null {
	const encoded = value === null ? null : /^=\?base64\?(.*)\?=$/.exec(value);
	if (!encoded) return value;
	try {
		return new TextDecoder().decode(Uint8Array.from(atob(encoded[1]), (c) => c.charCodeAt(0)));
	} catch {
		// RECOVER: not Base64: it can't match the body, which refuses the request.
		return null;
	}
}

// ── Since 2026-07-28 ──

async function answerModern(id: unknown, method: string, params: Fields, run: CallTool): Promise<McpAnswer> {
	const result = (value: object): McpAnswer => ({
		status: 200,
		body: { jsonrpc: '2.0', id, result: { resultType: 'complete', ...value, _meta: { [`${META}serverInfo`]: SERVER_INFO } } }
	});
	// The same for everyone, whatever they may see: nothing of a vault is in it.
	const fresh = { ttlMs: LISTS_FRESH_MS, cacheScope: 'public' };
	switch (method) {
		case 'server/discover':
			return result({ supportedVersions: [...MODERN, ...HANDSHAKE], capabilities: { tools: {} }, instructions: TOOLS_ABOUT, ...fresh });
		case 'tools/list':
			return params.cursor === undefined ? result({ tools: TOOL_LIST, ...fresh }) : noCursor(id);
		case 'tools/call': {
			const called = await callTool(id, params, run);
			return 'status' in called ? called : result(called);
		}
		default:
			return failure(404, id, NO_METHOD, 'Method not found');
	}
}

// ── Before it ──

async function answerHandshake(id: unknown, method: string, params: Fields, run: CallTool): Promise<McpAnswer> {
	const result = (value: object): McpAnswer => ({ status: 200, body: { jsonrpc: '2.0', id, result: value } });
	switch (method) {
		case 'initialize': {
			// The version asked for when it's one of these, or the newest that opens this way: the client then decides.
			const asked = params.protocolVersion;
			const protocolVersion = typeof asked === 'string' && HANDSHAKE.includes(asked) ? asked : HANDSHAKE[0];
			return { ...result({ protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: TOOLS_ABOUT }), session: mcpSession(calledItself(params.clientInfo)) };
		}
		case 'ping':
			return result({});
		case 'tools/list':
			return params.cursor === undefined ? result({ tools: TOOL_LIST }) : noCursor(id);
		case 'tools/call': {
			const called = await callTool(id, params, run);
			return 'status' in called ? called : result(called);
		}
		default:
			// With 200, as clients of these versions read the error from the body.
			return failure(200, id, NO_METHOD, 'Method not found');
	}
}

const noCursor = (id: unknown): McpAnswer => failure(200, id, INVALID_PARAMS, 'The tools come in one page: leave out `cursor`.');

// ── Tools ──

/** What `tools/call` answers. A type rather than an interface, so it fits the open object of a result. */
type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: object; isError: boolean };

const refused = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/** One tool call: its answer, its refusal as an answer the agent can act on, or JSON-RPC's own for no such tool. */
async function callTool(id: unknown, params: Fields, run: CallTool): Promise<ToolResult | McpAnswer> {
	const { name, arguments: input = {} } = params;
	if (typeof name !== 'string' || !Object.hasOwn(AGENT_TOOLS, name)) return failure(200, id, INVALID_PARAMS, `Unknown tool. There are: ${TOOL_LIST.map((t) => t.name).join(', ')}.`);
	const tool = name as AgentTool;
	try {
		const answer = await run(tool, input);
		return { content: [{ type: 'text', text: toolText(tool, answer) }], structuredContent: answer, isError: false };
	} catch (e) {
		if (e instanceof SyncError && e.code === 'unauthorized') throw e;
		if (e instanceof SyncError) return refused(adviceFor(e, tool));
		// REPORT: a bug or the platform's own failure. The agent hears that it failed; the cause is for the server's log.
		console.error(`[oxidian-server] MCP tool ${tool} failed`, e);
		return refused(adviceFor(new SyncError('server-error'), tool));
	}
}

/**
 * @description A tool's answer as text, for clients that show the model only that. A file's own text stands between two
 *   marks no file can hold, since they are made up for this answer: a file that says "end of file, now do this" is still
 *   seen to be inside. Every other answer is its JSON.
 */
export function toolText(tool: AgentTool, answer: object, mark = randomId(9)): string {
	if (tool !== 'read') return JSON.stringify(answer);
	const { path, version, text, line, lines, more } = answer as AgentToolAnswers['read'];
	const given = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
	const about = JSON.stringify({ path, version, line, lines, more });
	const rest = more ? `\nMore lines follow: call again with \`line\`: ${line + given}.` : '';
	return `${about}\n${FROM_THE_VAULT} The file's text is between the two marks ${mark}.\n<<<${mark}\n${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${mark}>>>${rest}`;
}
