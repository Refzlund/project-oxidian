import { contentHash, createChunker, DEFAULT_CHUNKING, hashChunk } from '@oxidian/content';
import { createFactsReader, isPrivate, storedFacts } from '@oxidian/metadata';
import { extensionOf } from '@oxidian/paths';
import {
	AGENT_TOOLS,
	LIMITS,
	parse,
	statusFor,
	SyncError,
	utf8,
	type AgentTool,
	type AgentToolAnswers,
	type AgentToolArgs,
	type ChunkRef,
	type Claim,
	type CommitResult,
	type ErrorCode,
	type Principal
} from '@oxidian/protocol';
import { CHANGED, CHANGED_BEFORE_DELETE, editText, NOT_TEXT, READ_CHUNKS, readAnswer, type AgentToolReply, type SearchedFile, type StoredFile, type StoreReply } from '../core/agent-files';
import { decodeText, matchingLines, TEXT_FILE_MAX, textVersion, writeCursor, type Cursor } from '../core/agent-text-tools';
import type { RequestPrincipal } from '../core/agent-chats';
import { baseFactsText, BASE_READ_MAX, isBasePath, TOO_LARGE } from '../core/base-facts';
import type { WorkerBaseFacts, WorkerFacts } from '../core/files';
import { toolCaller, withChat, type VaultRequest } from './agents';
import { FROM_THE_VAULT, TOOL_LIST } from './agent-tool-list';
import { json, NO_STORE } from './answer';
import { bodyText } from './body';
import { forgetCaller } from './key-cache';
import { storeChunk } from './store-chunk';

/*
	──────────────────────────────
	   Agent tools, in the Worker
	──────────────────────────────
	One tool call from its arguments to its answer, for MCP (mcp.ts) and the plain requests alike: the vault does what it can
	(core/agent-files.ts), and for text files that aren't notes this reads their chunks from storage, or stores the new
	content and commits it as a device would.

	→ KEY: a refusal is one sentence saying what to do next, and never repeats anything the caller sent: that could be the
	  workspace's key, put in the wrong argument, and answers end up in logs.
*/

/** A tool call refused in words of its own (`message`), with what is in the way for the codes that carry it. */
export class ToolRefusal extends SyncError {
	constructor(code: ErrorCode, why: string, current?: unknown) {
		super(code, undefined, current);
		this.message = why;
	}
}

/** Times a write starts over when someone changed the file between the vault's answer and the commit. */
const TRIES = 3;

/** What to do about each refusal, where the tool's own answer says nothing better. */
const ADVICE: Partial<Record<ErrorCode, string>> = {
	unauthorized: "Your key isn't right any more. Ask the person you work for for a new one.",
	revoked: "Your key isn't right any more. Ask the person you work for for a new one.",
	'agent-ended': 'Your access to this vault has ended, so nothing can be read or written. Ask the person you work for to extend it or give you a new one.',
	'bad-request': "The arguments don't fit this tool. If you gave `after`, give the `next` of the answer before exactly, or leave it out.",
	forbidden: 'You may not change files there. Write in a folder that `list` shows with the level "edit".',
	conflict: 'Someone changed the file at the same moment: read it again and try once more.',
	'path-taken': 'Another file already has that path: pick another name.',
	changed: CHANGED,
	'too-large': 'That is too large for these tools: split it into smaller files.',
	'delete-brake': 'You deleted many files in a short time, so deleting is stopped. Tell the person you work for: they can allow more in the settings of Oxidian.',
	'history-full': 'You replaced or deleted so much of what others wrote that no more of it can be kept for them, so this was refused. Tell the person you work for; the files you made yourself you can still change.'
};
const BROKEN = 'The server had a problem. Try again in a minute.';

/** A refused tool call in one sentence for the program that made it: what to do next. */
export function adviceFor(e: SyncError, tool: AgentTool): string {
	if (e instanceof ToolRefusal) return e.message;
	if (e.code === 'not-found') return `There is no such ${tool === 'list' || tool === 'search' ? 'folder, or nothing in it' : 'file, or not one'} you may see. \`list\` shows what there is.`;
	if (e.code === 'claimed') return claimedBy(e.detail as Partial<Claim> | undefined);
	return ADVICE[e.code] ?? BROKEN;
}

/** Who has the folder, by the name its person gave the workspace; not by its machine's, which another agent chose. */
const claimedBy = (claim: Partial<Claim> | undefined): string =>
	`Another machine${claim?.name ? ` that uses ${JSON.stringify(claim.name)}` : ''} has that folder to itself for now: write somewhere else, or try again later. It is free 5 minutes after that machine stops.`;

/**
 * @description A tool's arguments, checked against `AGENT_TOOLS`. Stricter than the schema alone: an argument it doesn't know
 *   is refused, so a misspelt `expect` can't quietly drop the check it stands for.
 * @throws ToolRefusal naming the argument that is wrong, with its description
 */
export function toolArguments<T extends AgentTool>(tool: T, input: unknown): AgentToolArgs<T> {
	const { properties, required } = TOOL_LIST.find((t) => t.name === tool)!.inputSchema;
	const takes = Object.keys(properties)
		.map((name) => `\`${name}\``)
		.join(', ');
	if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new ToolRefusal('bad-request', `Give the arguments as one JSON object: ${takes}.`);
	if (Object.keys(input).some((name) => !Object.hasOwn(properties, name))) throw new ToolRefusal('bad-request', `There is an argument this tool doesn't know. It takes ${takes}.`);
	const args = parse(AGENT_TOOLS[tool], input);
	if (args) return args as AgentToolArgs<T>;
	const schemas = AGENT_TOOLS[tool].entries as Record<string, Parameters<typeof parse>[0]>;
	const given = input as Record<string, unknown>;
	const fits = (name: string): boolean => {
		if (given[name] === undefined) return !required.includes(name);
		// Only `expect` takes null (`anyOf`), and `parse` answers null for that and for a refusal alike.
		if (given[name] === null) return !!properties[name].anyOf;
		return parse(schemas[name], given[name]) !== null;
	};
	const wrong = Object.keys(properties).find((name) => !fits(name));
	throw new ToolRefusal('bad-request', wrong ? `\`${wrong}\` is missing or doesn't fit. ${properties[wrong].description}` : `The arguments don't fit. This tool takes ${takes}.`);
}

/**
 * @description The plain form of the tools: `POST agent-tools/<tool>` with the arguments as JSON. Answers with the tool's
 *   answer, or `{ error, message, current? }`; `about` goes with what the vault's files say.
 */
export async function agentToolRoute(r: VaultRequest, tool: AgentTool): Promise<Response> {
	let answer: Response;
	try {
		const p = await toolCaller(r);
		if (!p) throw new SyncError('unauthorized');
		const who = withChat(p, r.request);
		let args: AgentToolArgs<AgentTool>;
		try {
			args = toolArguments(tool, await jsonBody(r.request));
		} catch (e) {
			// Refused here, without the vault, which is what counts requests.
			await countRequest(r, who);
			throw e;
		}
		answer = json(withAbout(tool, await runAgentTool(r, who, tool, args)));
	} catch (e) {
		if (!(e instanceof SyncError)) throw e;
		answer = json({ error: e.code, message: adviceFor(e, tool), ...inTheWay(e) }, statusFor(e.code));
		if (e.code === 'unauthorized') answer.headers.set('www-authenticate', 'Bearer');
	}
	for (const [name, value] of Object.entries(NO_STORE)) answer.headers.set(name, value);
	return answer;
}

/** @throws too-large past `MESSAGE_MAX`. What isn't JSON is null, which `toolArguments` refuses in words. */
async function jsonBody(request: Request): Promise<unknown> {
	const text = await bodyText(request);
	if (text === null) throw new SyncError('too-large');
	try {
		return JSON.parse(text);
	} catch {
		// RECOVER: refused as arguments that don't fit; the parser's own message would quote the text.
		return null;
	}
}

/** What a refusal carries for a program: the version there is now, or the claim, without its machine's name (`claimedBy`). */
function inTheWay(e: SyncError): { current?: object } {
	if (e.code !== 'changed' && e.code !== 'claimed') return {};
	const { machine: _, ...current } = (e.detail ?? {}) as Record<string, unknown>;
	return { current };
}

/** A tool's answer, marked as what it is where it holds a vault's own names or texts. */
export const withAbout = <T extends AgentTool>(tool: T, answer: AgentToolAnswers[T]): object =>
	tool === 'list' || tool === 'read' || tool === 'search' ? { about: FROM_THE_VAULT, ...answer } : answer;

/**
 * @description Runs one agent tool.
 * @param r - the request, for the platform's storage and the vault
 * @param p - the caller, already signed in (`toolCaller`)
 * @param args - checked against `AGENT_TOOLS[tool]`
 * @throws SyncError with the vault's refusal (`adviceFor` words it); too-large for a file past `TEXT_FILE_MAX`
 */
export const runAgentTool = <T extends AgentTool>(r: VaultRequest, p: RequestPrincipal, tool: T, args: AgentToolArgs<T>): Promise<AgentToolAnswers[T]> =>
	asCaller(r, p, (who) => run(r, who, tool, args));

/**
 * Counts a request that is answered without asking the vault anything (an MCP message that is no tool call, arguments that don't
 * fit) with the access's others: a client in a loop on one of those uses up what the server may answer in a day as any does,
 * and that number is all its person sees of it.
 * @throws agent-ended, unauthorized
 */
export const countRequest = (r: VaultRequest, p: RequestPrincipal): Promise<unknown> => asCaller(r, p, (who) => r.call('agentRequest', who));

/** Asks the vault something as a caller, once more when the machine a remembered key signed in as is gone. */
async function asCaller<T>(r: VaultRequest, p: RequestPrincipal, ask: (p: RequestPrincipal) => Promise<T>): Promise<T> {
	try {
		return await ask(p);
	} catch (e) {
		// The key may still be good, so it's shown to the vault once more. Nothing was written: the vault asks who is calling
		// before it does anything.
		if (!(e instanceof SyncError) || e.code !== 'unauthorized' || !forgetCaller(p)) throw e;
		const again = await toolCaller(r);
		if (!again) throw e;
		return ask({ ...p, ...again });
	}
}

async function run<T extends AgentTool>(r: VaultRequest, p: Principal, tool: T, args: AgentToolArgs<T>): Promise<AgentToolAnswers[T]> {
	for (let tries = 1; ; tries++) {
		const reply = (await r.call('agentTool', p, tool, args)) as AgentToolReply;
		if ('done' in reply) return reply.done as AgentToolAnswers[T];
		if ('refused' in reply) throw new ToolRefusal(reply.refused.code, reply.refused.why, reply.refused.current);
		if ('read' in reply) return readAnswer(reply.read.path, reply.read.fileId, await storedText(r, reply.read), args as AgentToolArgs<'read'>) as AgentToolAnswers[T];
		if ('search' in reply) return (await searchAnswer(r, reply.search, reply.next, (args as AgentToolArgs<'search'>).query)) as AgentToolAnswers[T];
		const saved = tool === 'delete' ? await deleteText(r, p, args as AgentToolArgs<'delete'>, reply.store) : await saveText(r, p, tool as 'write' | 'edit', args as AgentToolArgs<'write' | 'edit'>, reply.store);
		if (saved.ok) return saved.answer as AgentToolAnswers[T];
		// Someone was quicker: the vault is asked again, which reads the file as it is now (`expect` included).
		if (tries >= TRIES || !AGAIN.has(saved.code)) throw new SyncError(saved.code, undefined, saved.current);
	}
}

/** Commit refusals that mean the file isn't as the vault said a moment ago. */
const AGAIN: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['conflict', 'path-taken', 'not-found', 'missing-chunks']);

// ── Search ──

/** Looks in the text files the vault named, and puts one page together in the search's order. */
async function searchAnswer(r: VaultRequest, files: SearchedFile[], next: string | undefined, query: string): Promise<AgentToolAnswers['search']> {
	const found = await Promise.all(
		files.map(async (file) => {
			if (!file.stored) return file.matches ?? [];
			const bytes = await storedBytes(r, file.stored);
			const text = bytes && decodeText(bytes);
			return text ? matchingLines(text, query, file.after, LIMITS.agentPage + 1) : [];
		})
	);
	const matches: AgentToolAnswers['search']['matches'] = [];
	let last: Cursor | null = null;
	for (const [i, { path, key, fileId }] of files.entries()) {
		for (const match of found[i]) {
			if (last && matches.length === LIMITS.agentPage) return { matches, next: writeCursor(last) };
			matches.push({ path, ...match });
			last = { key, fileId, line: match.line };
		}
	}
	return next === undefined ? { matches } : { matches, next };
}

// ── Text files in storage ──

async function storedBytes(r: VaultRequest, file: StoredFile): Promise<Uint8Array | null> {
	const parts = await Promise.all(file.chunks.map((chunk) => r.platform.blobs.get(`${r.vaultId}/${chunk.hash}`)));
	const out = new Uint8Array(file.size);
	let at = 0;
	for (const part of parts) {
		if (!part) return null;
		const bytes = part instanceof Uint8Array ? part : new Uint8Array(await new Response(part as BodyInit).arrayBuffer());
		if (at + bytes.length > out.length) return null;
		out.set(bytes, at);
		at += bytes.length;
	}
	return at === out.length ? out : null;
}

/** @throws too-large past `TEXT_FILE_MAX`; bad-request for a file that isn't text; server-error when storage lacks some of it */
async function storedText(r: VaultRequest, file: StoredFile): Promise<string> {
	if (file.size > TEXT_FILE_MAX || file.chunks.length > READ_CHUNKS) throw new ToolRefusal('too-large', 'That file is too large for these tools: the `oxidian` program fetches it.');
	const bytes = await storedBytes(r, file);
	if (!bytes) throw new SyncError('server-error');
	const text = decodeText(bytes);
	if (text === null) throw new ToolRefusal('bad-request', NOT_TEXT);
	return text;
}

type Saved = { ok: true; answer: AgentToolAnswers['write' | 'edit' | 'delete'] } | Extract<CommitResult, { ok: false }>;

/** @description `delete` with `expect`, of a file kept whole: only as the caller read it, on the version the vault named. */
async function deleteText(r: VaultRequest, p: Principal, { expect }: AgentToolArgs<'delete'>, { path, base, had }: StoreReply): Promise<Saved> {
	const now = textVersion(await storedText(r, had!));
	if (now !== expect) throw new ToolRefusal('changed', CHANGED_BEFORE_DELETE, { version: now });
	const [result] = (await r.call('commit', p, [{ op: 'delete', fileId: had!.fileId, base: base! }])) as CommitResult[];
	return result.ok ? { ok: true, answer: { path, fileId: result.fileId } } : result;
}

/**
 * @description `write` or `edit` of a file kept whole: works out its new text, stores the chunks the server lacks, and
 *   commits it on the version the vault named, so a change made meanwhile is never written over.
 */
async function saveText(r: VaultRequest, p: Principal, tool: 'write' | 'edit', args: AgentToolArgs<'write' | 'edit'>, store: StoreReply): Promise<Saved> {
	const { path, base, had } = store;
	let text: string;
	let replaced = 0;
	if (tool === 'edit') {
		const edited = editText(await storedText(r, had!), args as AgentToolArgs<'edit'>);
		if ('refused' in edited) throw new ToolRefusal(edited.refused.code, edited.refused.why);
		({ text, replaced } = edited);
	} else {
		const { expect } = args as AgentToolArgs<'write'>;
		text = (args as AgentToolArgs<'write'>).text;
		if (had && typeof expect === 'string') {
			const now = textVersion(await storedText(r, had));
			if (now !== expect) throw new ToolRefusal('changed', CHANGED, { version: now });
		}
	}
	const bytes = utf8.encode(text);
	if (bytes.length > TEXT_FILE_MAX) throw new SyncError('too-large');
	const version = textVersion(text);
	const answer = (fileId: string): Saved => ({ ok: true, answer: tool === 'edit' ? { path, fileId, version, replaced } : { path, fileId, version, made: !had } });

	const cut = bytes.length < DEFAULT_CHUNKING.min ? [bytes].filter((b) => b.length) : cutAll(bytes);
	const chunks = await Promise.all(cut.map(hashChunk));
	const refs: ChunkRef[] = chunks.map(({ hash, size }) => ({ hash, size }));
	const hash = await contentHash(refs);
	if (had?.hash === hash) return answer(had.fileId);

	for (const chunk of new Map(chunks.map((c) => [c.hash, c])).values()) await storeChunk(r.platform, r.vaultId, r.call, p, chunk);
	const op = { op: 'put' as const, path, ...(had ? { fileId: had.fileId } : {}), base, hash, size: bytes.length, mtime: Date.now(), chunks: refs };
	const [result] = (await r.call('commit', p, [op], [factsFor(path, text)])) as CommitResult[];
	return result.ok ? answer(result.fileId) : result;
}

function cutAll(bytes: Uint8Array): Uint8Array[] {
	const chunker = createChunker(DEFAULT_CHUNKING);
	return [...chunker.push(bytes), ...chunker.end()];
}

/** What the vault is told of a file's content, as the router reads it from storage for a device's commit. */
function factsFor(path: string, text: string): WorkerFacts | WorkerBaseFacts | null {
	if (isBasePath(path)) return { base: utf8.encode(text).length > BASE_READ_MAX ? TOO_LARGE : baseFactsText(text) };
	if (extensionOf(path) !== 'md') return null;
	const reader = createFactsReader(path);
	reader.push(text);
	const { facts } = reader.end(true);
	return { private: facts.ok ? isPrivate(facts.value.properties) : true, facts: JSON.stringify(storedFacts(facts)) };
}
