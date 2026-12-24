/** Every error the server returns is one of these codes, never free text. */
export const ERROR_MESSAGES = {
	'bad-request': 'The request was malformed.',
	unauthorized: 'This device is not signed in.',
	revoked: 'This device was removed from the vault.',
	'outdated-client': 'Update Oxidian to keep syncing.',
	conflict: 'Someone changed this file first.',
	forbidden: 'You are not allowed to do that.',
	'not-found': 'That file or vault does not exist.',
	'old-epoch': 'This note was rebuilt; reloading it.',
	'too-large': 'That is larger than the server accepts in one piece.',
	'missing-chunks': 'Some parts of the file were not uploaded yet.',
	'bad-hash': 'The uploaded data did not match its hash.',
	'invite-used': 'That invite has already been used or has expired.',
	'already-set-up': 'This vault has already been set up.',
	'path-taken': 'Another file already has that path.',
	/** The vault's own copy of Oxidian predates `JOIN_CHOICES_PLUGIN`: a join file's choices would be ignored. */
	'plugin-too-old': "This vault's copy of Oxidian is too old to take choices made while installing.",
	/** A widget's set-properties found a property it sets changed since the device saw it; the answer carries `current`. */
	changed: 'That changed on another device since you last saw it.',
	/** Its key is right, but the workspace was ended or ran out (agents.ts). Only the holder of the key is told so. */
	'agent-ended': 'This access to the vault has ended. Ask the person who gave it for a new one.',
	/** Another agent's machine holds the folder (`POST claims`); the answer carries that claim as `current`. */
	claimed: 'Another agent is working in that folder.',
	/** A note edited live can't become a file of an exact folder (`FoldersState.exact`): moved there, or merged there from a lane. */
	'exact-folder': "That folder keeps exact files, so a note that is edited live can't be moved there. Write the file in the folder itself instead.",
	/** `LIMITS.lanesOpenMax`. */
	'too-many': 'Too many lanes are open already. Merge one first, or discard one nobody needs any more.',
	/** An agent deleted more than `LIMITS.agentDeletesHour`; nothing more is deleted until its person allows it. */
	'delete-brake': 'Too many files deleted in a short time. The person who gave this access must allow more.',
	/** An agent replaced or deleted as much of what others wrote as its changes may have kept (server `AGENT_HISTORY_BYTES_MAX`). */
	'history-full': 'As much of what others wrote was replaced or deleted through this access as can be kept for them. More is possible as those texts pass 30 days.',
	/** `includePrivate`, from a server that can't give Private files yet (before `AgentsAnswer.privateToo`). */
	'no-private': "Your Oxidian server can't give Private files to an AI yet. Update it first.",
	// Never sent by the server: what the client calls an answer without a code of ours (Cloudflare's own pages).
	'rate-limited': "The server is over its request limit (on Cloudflare's free plan, about 100,000 a day). Sync carries on when the limit resets.",
	'server-error': 'The server had a problem. Sync tries again shortly.',
	network: "Couldn't reach the server."
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export class SyncError extends Error {
	constructor(
		readonly code: ErrorCode,
		readonly status = statusFor(code),
		readonly detail?: unknown
	) {
		super(ERROR_MESSAGES[code]);
	}
}

export function statusFor(code: ErrorCode): number {
	switch (code) {
		case 'unauthorized':
			return 401;
		case 'revoked':
		case 'forbidden':
		case 'agent-ended':
			return 403;
		case 'not-found':
			return 404;
		case 'conflict':
		case 'changed':
		case 'path-taken':
		case 'already-set-up':
		case 'invite-used':
		case 'plugin-too-old':
		case 'claimed':
		case 'delete-brake':
		case 'history-full':
		case 'exact-folder':
		case 'too-many':
			return 409;
		case 'too-large':
			return 413;
		case 'outdated-client':
			return 426;
		case 'rate-limited':
			return 429;
		case 'server-error':
			return 500;
		case 'network':
			return 0;
		default:
			return 400;
	}
}

/** Refusals whose answer carries what is in the way (`current`); any other detail stays in the server's log. */
export const CODES_WITH_CURRENT: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['changed', 'claimed']);

export function isErrorCode(value: unknown): value is ErrorCode {
	return typeof value === 'string' && value in ERROR_MESSAGES;
}
