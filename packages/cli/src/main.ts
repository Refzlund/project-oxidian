import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { constants } from 'node:os';
import { readArgs, type Asked } from './args';
import { BACKGROUND, runBackground } from './background';
import { answerAsCalled, asCalled, calledAs, standingIn } from './called';
import { runCommand, type Answer } from './commands';
import { Failure, failureOf, localFailure, usage } from './failure';
import { EXIT } from './index';
import { proxyPlan, restartWith, runtime } from './net';
import { joinedFolders } from './state';
import { Strays } from './stray';
import { failureText, helpText } from './text';

/** The release it was built with, the server's own (`scripts/build.ts`); a run from source has none. */
declare const OXIDIAN_VERSION: string | undefined;

/** This program's version, for `--version` and for telling the server (`AgentSessionRequest.build`). */
export const VERSION = typeof OXIDIAN_VERSION === 'string' ? OXIDIAN_VERSION : '0.0.0-dev';

/** Anything with the shape of a workspace key, which nothing printed ever holds (a mistyped command repeats its arguments). */
const withoutKeys = (text: string): string => text.replace(/oxw1\.[A-Za-z0-9_.-]+/g, 'oxw1.…');

/** Lines as printed. A file's name may hold a line break or a terminal's own codes, and must not pass for this program's words. */
const printed = (lines: readonly string[]): string => `${lines.map((l) => l.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '\uFFFD')).join('\n')}\n`;

/**
 * @description Writes to a stream and waits for it to be taken: a pipe may otherwise lose what was written as the process ends.
 *   A reader that had enough (`oxidian ls | head`) is no failure: what was asked for is done, and nobody is there to be told.
 * @throws when it couldn't be written for any other reason, such as a full disk
 */
const write = (stream: NodeJS.WriteStream, text: string) =>
	new Promise<void>((resolve, reject) => {
		// (A stream tells of an error by an event too, and one nobody listens to ends the process with a stack trace.)
		const taken = (e?: Error | null) => (!e || (e as NodeJS.ErrnoException).code === 'EPIPE' ? resolve() : reject(e));
		stream.on('error', taken);
		stream.write(withoutKeys(text), taken);
	});

/** Runs this same program once more, able to use the proxy its environment names, and ends as that one does. */
function again(args: string[]): Promise<number> {
	const next = restartWith(args, process.env);
	// (Node 22 warns with every run that its proxy support is new, which says nothing to whoever ran this.)
	const child = spawn(process.execPath, ['--disable-warning=UNDICI-EHPA', ...process.execArgv, process.argv[1], ...next.args], { env: next.env as NodeJS.ProcessEnv, stdio: 'inherit', windowsHide: true });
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
	const strays = argv[0] === BACKGROUND ? null : new Strays();
	// A link given to `join` holds the key, and others on the machine can read a process's arguments. Under Node, on Linux and
	// macOS, a new title is written over them (its documentation says so); this process may wait a while for the one it starts
	// again (`again`, which only Node needs). Bun leaves them as they are.
	if (argv.some((arg) => arg.includes('oxw1.'))) process.title = 'oxidian';
	try {
		const [first] = argv;
		if (first === BACKGROUND) return await background(argv[1]);
		const asked = readArgs(argv);
		const local = ['help', 'version', 'log', 'stop'].includes(asked.command) || asked.options.help;
		if (!local && proxyPlan(process.env, runtime()) === 'restart') return await again(argv);
		const { json, text } = await answerTo(asked);
		if (json.ok && strays?.now.length) throw localFailure(strays.now[0]);
		if (text.length) await write(process.stdout, asJson ? `${JSON.stringify(answerAsCalled(json, calledAs()))}\n` : asCalled(printed(text), calledAs()));
		return json.exit ?? EXIT.ok;
	} catch (e) {
		const f = Failure.from(answerAsCalled((e instanceof Failure ? e : failureOf(e)).json, calledAs()));
		// As text it goes where errors go; as JSON the caller reads one place whatever happened.
		const inWords = () => write(process.stderr, `oxidian: ${printed(failureText(f.json))}`);
		// (It may be that very place that can't be written to.)
		await (asJson ? write(process.stdout, `${JSON.stringify(f.json)}\n`).catch(inWords) : inWords());
		return f.exit;
	}
}

/** The real path of the folder the caller stands in. @throws Failure when it was deleted under them, which only Unix allows */
async function here(): Promise<string> {
	const at = standingIn();
	if (at === null) throw usage('The folder this was run in is gone.', 'Go to one that is there (`cd` with its whole path), then run the command again.');
	return realpath(at);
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
	return runCommand(asked, { version: VERSION, script: await realpath(process.argv[1]), cwd: await here() });
}

/**
 * Lets the process end with an exit code once its last connections have closed, and ends it itself when they take long.
 * → GOTCHA: never `process.exit` at once: Node on Windows then sometimes dies while its `fetch` closes a connection
 *   (0xC0000409, read as exit code 9), after the answer was printed. Seen 2026-12-22 with Node 25.9.
 */
function endWith(code: number): void {
	process.exitCode = code;
	setTimeout(() => process.exit(code), 3_000).unref();
}

main(process.argv.slice(2)).then(endWith, (e: unknown) => {
	console.error(e);
	endWith(EXIT.failed);
});
