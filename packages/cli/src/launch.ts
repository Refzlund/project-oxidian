/*
	Starting a process that goes on after this one, and holds nothing of it.

	→ GOTCHA: on Windows, Node hands on to a child every handle it was itself given to inherit, not only the child's own
	  streams. PowerShell gives it some: the shell's output then stays open for as long as the background process runs, and an
	  agent that waits for a command's output waits for ever. Measured 2026-12-22 with Node 25.9 under PowerShell 5.1: spawned
	  by Node, or by `start /b`, it stayed open until the child ended; started by `Start-Process`, it closed at once. Bun
	  hands on nothing more than it's told to.
*/
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

/** A started process, as far as it can be told. */
export interface Launched {
	/** Why it isn't running any more, or null while it is. */
	ended(): string | null;
}

interface Program {
	exe: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
}

/** One argument as a Windows command line holds it (the rules of `CommandLineToArgvW`). */
export const windowsArgument = (arg: string): string => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/**
 * Whether a process with this number runs.
 * → GOTCHA: on Linux one that ended keeps its number until its parent asks how. In a container whose first process never does
 *   that (`sleep infinity`), it does for good, and can still be "signalled".
 */
export function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
	return !hasEnded(pid);
}

/** Whether a process that still has its number has ended, as Linux says: the letter after its name, which is in brackets. */
function hasEnded(pid: number): boolean {
	if (process.platform !== 'linux') return false;
	try {
		return /^[ZX]/.test(readFileSync(`/proc/${pid}/stat`, 'latin1').split(') ').at(-1)!);
	} catch {
		// RECOVER: not to be seen by this user, or gone this moment: as the signal said.
		return false;
	}
}

function direct({ exe, args, cwd, env }: Program): Launched {
	let ended: string | null = null;
	const child = spawn(exe, args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
	child.on('error', (e) => (ended = e.message));
	child.on('exit', (code) => (ended = `it stopped with exit code ${code}`));
	child.unref();
	return { ended: () => ended };
}

/** The command line travels in the environment: no quoting of PowerShell's to get wrong, and nothing in it is run as code. */
const START = '$a = $env:OXIDIAN_START_ARGS; $e = $env:OXIDIAN_START_EXE; $env:OXIDIAN_START_ARGS = $null; $env:OXIDIAN_START_EXE = $null; (Start-Process -WindowStyle Hidden -PassThru -FilePath $e -ArgumentList $a).Id';

/** Starts it by `Start-Process`. Null when this Windows doesn't let that run. */
async function throughShell({ exe, args, cwd, env }: Program): Promise<Launched | null> {
	const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
	const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', START], {
		cwd,
		env: { ...env, OXIDIAN_START_EXE: exe, OXIDIAN_START_ARGS: args.map(windowsArgument).join(' ') },
		stdio: ['ignore', 'pipe', 'ignore'],
		windowsHide: true
	});
	const failed = new Promise<string>((resolve) => child.on('error', () => resolve('')));
	const pid = Number.parseInt(await Promise.race([text(child.stdout), failed]), 10);
	return Number.isInteger(pid) ? { ended: () => (processExists(pid) ? null : 'it stopped') } : null;
}

/** Starts a process of its own, apart from this one and from whatever started this one. */
export async function launch(program: Program): Promise<Launched> {
	const inherits = process.platform === 'win32' && !('bun' in process.versions);
	return (inherits ? await throughShell(program) : null) ?? direct(program);
}
