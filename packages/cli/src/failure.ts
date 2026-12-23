/*
	What went wrong, as the caller gets it: an exit code, a code to branch on, a sentence, and what to do about it. The
	callers are programs that do what the text says, so every failure they can end in goes through here.
*/
import { SyncError, type Claim } from '@oxidian/protocol';
import { DiskRefusal, FolderGone } from './disk';
import { EXIT, type ExitCode, type FailureJson } from './index';

/** A command's failure. Travels from the background process to a command as its `json`. */
export class Failure extends Error {
	constructor(
		readonly exit: ExitCode,
		readonly code: string,
		message: string,
		readonly hint?: string
	) {
		super(message);
	}

	get json(): FailureJson {
		return { ok: false, exit: this.exit, code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}) };
	}

	static from(json: FailureJson): Failure {
		return new Failure(json.exit, json.code, json.message, json.hint);
	}
}

export const usage = (message: string, hint = 'Run `oxidian help` to see the commands.'): Failure => new Failure(EXIT.usage, 'usage', message, hint);

/** An access that was ended, or had an end that has come: the server doesn't say which. */
export const ENDED = 'This access to the vault has ended.';

export const signedOut = (code: 'unauthorized' | 'agent-ended'): Failure =>
	new Failure(
		EXIT.signedOut,
		code,
		code === 'agent-ended' ? ENDED : 'The key this folder was joined with no longer works: it was replaced, or was never right.',
		code === 'agent-ended'
			? 'Your files here are untouched, but nothing more is sent. Ask the person who gave it to let it go on, then run the command again; or for a new link, and run `oxidian join` with it in another folder.'
			: 'Your files here are untouched, but nothing more is sent. Ask the person you work for for the new link, then run `oxidian join` with it in the same folder.'
	);

/** `why` (a system's own words for a failed connection) goes in the message, for whoever has to open the network. */
export const offline = (server: string, why?: string): Failure =>
	new Failure(
		EXIT.offline,
		'network',
		`The server ${server} couldn't be reached${why ? ` (${why})` : ''}.`,
		'Check that this machine may connect to that address, then run the command again. Files you changed are kept here and go up once it answers.'
	);

/** What a refused claim or write says about who has the folder. */
export function claimedBy(claim: unknown): string {
	const c = claim as Partial<Claim> | null;
	if (!c?.folder || !c.name) return 'Another agent is working in that folder.';
	const minutes = c.until ? Math.max(1, Math.ceil((c.until - Date.now()) / 60_000)) : null;
	return `"${c.folder}" is claimed by ${c.name}${c.machine ? ` (${c.machine})` : ''}${minutes ? `, for at most ${minutes} more minute${minutes === 1 ? '' : 's'} unless it renews` : ''}.`;
}

/** What stopped a flush on this machine itself, in its own words: never told as the server's or the network's doing. */
export function localFailure(e: unknown): Failure {
	const f = failureOf(e);
	// (The folder being gone has its own code, which `leave` heeds.)
	return new Failure(EXIT.machine, f.code, f.message, f.hint ?? 'Put that right on this machine, then run the command again. What you changed is still in the folder.');
}

/**
 * @description Any error a command met, as its failure.
 * @param server - named when it couldn't be reached
 * @param about - the path or thing asked for, for the server's "not found" and "not allowed"
 */
export function failureOf(e: unknown, server = 'of this folder', about?: string): Failure {
	if (e instanceof Failure) return e;
	if (e instanceof FolderGone) return new Failure(EXIT.failed, 'folder-gone', e.message, 'Run `oxidian join` again to make it anew; everything that was sent is still in the vault.');
	if (e instanceof DiskRefusal) return new Failure(EXIT.failed, `path-${e.reason}`, e.message);
	if (!(e instanceof SyncError)) {
		const system = (e as NodeJS.ErrnoException | null)?.code;
		const message = e instanceof Error ? e.message : String(e);
		if (system === 'ENOSPC') return new Failure(EXIT.machine, 'disk-full', 'This machine\'s disk is full.', 'Free some space, then run the command again.');
		if (system === 'EACCES' || system === 'EPERM' || system === 'EROFS') return new Failure(EXIT.machine, 'no-permission', `This machine doesn't allow that: ${message}.`, 'Give this user write access there, or join in another folder.');
		return new Failure(EXIT.failed, 'error', message);
	}
	const it = about ? `"${about}"` : 'That';
	switch (e.code) {
		case 'network':
			return offline(server);
		case 'unauthorized':
		case 'agent-ended':
			return signedOut(e.code);
		case 'revoked':
			return signedOut('unauthorized');
		case 'not-found':
			return new Failure(EXIT.failed, e.code, `${it} isn't there, or isn't in the folders you may use.`, 'Run `oxidian ls` to see what is, and `oxidian status` for the folders you may use.');
		case 'forbidden':
			return new Failure(EXIT.refused, e.code, `You may not change ${about ? it : 'that'}.`, 'Run `oxidian status` to see the folders you may edit, or ask the person you work for.');
		case 'claimed':
			return new Failure(EXIT.refused, e.code, claimedBy(e.detail), 'Work in another folder, or try again later.');
		case 'delete-brake':
			return new Failure(EXIT.refused, e.code, 'The server stopped the deletes made through this access: more than 100 files in an hour. What wasn\'t deleted by then is still in the vault.', 'Ask the person you work for to allow more (Settings → Sync → AI access), or wait an hour.');
		case 'history-full':
			return new Failure(
				EXIT.refused,
				e.code,
				'So much of what others wrote was replaced or deleted through this access (256 MB in 30 days) that no more of it can be kept for them, so the server refuses it.',
				'Tell the person you work for. New files, and the files you made yourself, can still be changed.'
			);
		case 'conflict':
		case 'changed':
			return new Failure(EXIT.refused, e.code, `${it} changed in the vault meanwhile.`, 'Look at it as it is now, then try again.');
		case 'path-taken':
			return new Failure(EXIT.refused, e.code, `${about ? it : 'That name'} is taken.`, 'Pick another name.');
		case 'rate-limited':
			return new Failure(
				EXIT.failed,
				e.code,
				'The server answers nobody for now: its host stopped it, as it had more requests than the host lets it have.',
				'Run the command again in an hour, and refused still, after midnight UTC. What you changed is kept here. If you run it in a loop, run it less often.'
			);
		case 'outdated-client':
			return new Failure(EXIT.failed, e.code, 'This program is too old for the server.', 'Fetch the program from the server again (the first line you were given), then run the command again.');
		case 'server-error':
			return new Failure(EXIT.failed, e.code, 'The server had a problem.', 'Try again in a minute.');
		default:
			return new Failure(EXIT.failed, e.code, e.message);
	}
}
