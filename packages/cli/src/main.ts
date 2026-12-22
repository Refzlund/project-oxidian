import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { constants } from 'node:os';
import { readArgs, type Asked } from './args';
import { BACKGROUND, runBackground } from './background';
import { runCommand, type Answer } from './commands';
import { Failure, failureOf, usage } from './failure';
import { EXIT } from './index';
import { proxyPlan, restartWith, runtime } from './net';
import { joinedFolders } from './state';
import { failureText, helpText } from './text';

/** The release it was built with, the server's own (`scripts/build.ts`); a run from source has none. */
declare const OXIDIAN_VERSION: string | undefined;

/** This program's version, for `--version` and for telling the server (`AgentSessionRequest.build`). */
export const VERSION = typeof OXIDIAN_VERSION === 'string' ? OXIDIAN_VERSION : '0.0.0-dev';

/** Anything with the shape of a workspace key, which nothing printed ever holds (a mistyped command repeats its arguments). */
const withoutKeys = (text: string): string => text.replace(/oxw1\.[A-Za-z0-9_.-]+/g, 'oxw1.…');

/** Writes to a stream and waits for it to be taken: a pipe may otherwise lose what was written as the process ends. */
const write = (stream: NodeJS.WriteStream, text: string) => new Promise<void>((resolve) => stream.write(withoutKeys(text), () => resolve()));

/** Runs this same program once more, able to use the proxy its environment names, and ends as that one does. */
function again(args: string[]): Promise<number> {
	const next = restartWith(args, process.env);
	const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...next.args], { env: next.env as NodeJS.ProcessEnv, stdio: 'inherit', windowsHide: true });
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
	return new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('exit', (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
	});
}

async function background(id: string | undefined): Promise<number> {
	const state = (await joinedFolders()).find((s) => s.id === id);
	if (!state) throw usage('The background process is started by `oxidian join` and `oxidian watch`.');
	await runBackground(state, VERSION);
	return EXIT.ok;
}

/** Runs the program. Returns its exit code; everything it has to say is written by then. */
async function main(argv: string[]): Promise<number> {
	// Read from the words themselves, so that even arguments that make no sense are answered in the form asked for.
	const asJson = argv.includes('--json');
	try {
		const [first] = argv;
		if (first === BACKGROUND) return await background(argv[1]);
		const asked = readArgs(argv);
		const local = ['help', 'version', 'log', 'stop'].includes(asked.command) || asked.options.help;
		if (!local && proxyPlan(process.env, runtime()) === 'restart') return await again(argv);
		const { json, text } = await answerTo(asked);
		if (text.length) await write(process.stdout, asJson ? `${JSON.stringify(json)}\n` : `${text.join('\n')}\n`);
		return json.exit ?? EXIT.ok;
	} catch (e) {
		const f = e instanceof Failure ? e : failureOf(e);
		// As text it goes where errors go; as JSON the caller reads one place whatever happened.
		if (asJson) await write(process.stdout, `${JSON.stringify(f.json)}\n`);
		else await write(process.stderr, `oxidian: ${failureText(f.json).join('\n')}\n`);
		return f.exit;
	}
}

async function answerTo(asked: Asked): Promise<Answer> {
	if (asked.command === 'version') return { json: { ok: true, version: VERSION } as Answer['json'], text: [VERSION] };
	if (asked.command === 'help' || asked.options.help) {
		const about = asked.command === 'help' ? (asked.args[0] ?? null) : asked.command;
		// Checked as a command line of its own, for the same words about one that isn't there.
		if (about !== null) readArgs([about, '--help']);
		const text = helpText(about, VERSION);
		return { json: { ok: true, text: text.join('\n') } as Answer['json'], text };
	}
	return runCommand(asked, { version: VERSION, script: await realpath(process.argv[1]), cwd: await realpath(process.cwd()) });
}

// Ended rather than left to end: an engine that just stopped may have a socket closing for some seconds yet.
main(process.argv.slice(2)).then(
	(code) => process.exit(code),
	(e: unknown) => {
		console.error(e);
		process.exit(EXIT.failed);
	}
);
