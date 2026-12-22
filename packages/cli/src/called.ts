/*
	How the caller started this program, so that every command it's told to run is one it can run as it stands.

	→ KEY: never a bare `oxidian flush`: there is no such command on an agent's machine, and one that goes looking for it
	  (`npx oxidian`) would run a stranger's package. Messages are written with `oxidian …` in the sources, by whichever
	  process has something to say, and get the caller's own words here, where they're printed.
*/
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import type { ProgramRuntime } from '@oxidian/protocol';

/** What a process knows of how it was started. */
export interface Started {
	runtime: ProgramRuntime;
	/** The runtime's own file, and this program's. */
	execPath: string;
	script: string;
	/** Where the caller stands; null when that folder is gone (`standingIn`). */
	cwd: string | null;
	path: string;
	platform: NodeJS.Platform;
	/** Whether a file is there. */
	there: (at: string) => boolean;
}

/** The folder the caller stands in; null when it was deleted under them, which is an error to ask for then. */
export function standingIn(): string | null {
	try {
		return process.cwd();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
		return null;
	}
}

const started = (): Started => ({
	runtime: 'bun' in process.versions ? 'bun' : 'node',
	execPath: process.execPath,
	script: process.argv[1],
	cwd: standingIn(),
	path: process.env.PATH ?? process.env.Path ?? '',
	platform: process.platform,
	there: existsSync
});

/** A path as every shell takes it: with `/` (Windows' own `\` is lost in a Unix shell there), in quotes when it must be. */
function inShell(path: string, platform: NodeJS.Platform): string {
	const plain = platform === 'win32' ? path.replaceAll('\\', '/') : path;
	return /^[\w@%+=:,./-]+$/.test(plain) ? plain : `"${plain}"`;
}

/** This program's file as a command run where the caller stands names it. */
export function scriptAs({ script, cwd, platform }: Started = started()): string {
	const near = cwd === null ? '' : relative(cwd, script);
	return inShell(near && !near.startsWith('..') && !isAbsolute(near) ? near : script, platform);
}

/** The words that start this program again as the caller started it: `node oxidian.mjs`. */
export function calledAs(at: Started = started()): string {
	// (A runtime started by its whole path is named so only when its short name wouldn't find one.)
	const files = at.platform === 'win32' ? [`${at.runtime}.exe`, `${at.runtime}.cmd`] : [at.runtime];
	const found = at.path.split(delimiter).some((dir) => dir && files.some((file) => at.there(join(dir, file))));
	return `${found ? at.runtime : inShell(at.execPath, at.platform)} ${scriptAs(at)}`;
}

/** A text with every command in it as the caller would run it. */
export const asCalled = (text: string, how: string): string => text.replace(/(`|Usage: )oxidian (?=[a-z<])/g, (_, before: string) => `${before}${how} `);

/** An answer's own sentences, likewise; what it says of the vault (paths, properties) stays as it is. */
export function answerAsCalled<T extends object>(json: T, how: string): T {
	const say = (value: unknown): unknown => (typeof value === 'string' ? asCalled(value, how) : Array.isArray(value) ? value.map(say) : value);
	const reason = (item: unknown): unknown => (typeof item === 'object' && item !== null && 'why' in item ? { ...item, why: say(item.why) } : item);
	return Object.fromEntries(
		Object.entries(json).map(([key, value]) => {
			if (['message', 'hint', 'text', 'lines'].includes(key)) return [key, say(value)];
			return [key, Array.isArray(value) ? value.map(reason) : value];
		})
	) as T;
}
