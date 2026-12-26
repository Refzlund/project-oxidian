/*
	Reads what the program was called with. One table says every command, its arguments and its options; the help is printed
	from it too, so the two can't disagree.
*/
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { KEY_VARIABLE, parse, VaultPathSchema } from '@oxidian/protocol';
import { usage } from './failure';
import { inside } from './state';

/** An option: whether it takes a value (its name in the help), and what it does. */
export interface Option {
	value?: string;
	about: string;
	/** It may be given several times. */
	many?: boolean;
	/** Arguments that follow it are more of its values, so none may stand before it: nobody could say what that one was for. */
	follow?: boolean;
}

export interface Command {
	/** Its arguments, as the help shows them. */
	args: string;
	/** Fewest and most arguments. */
	takes: [number, number];
	about: string;
	options?: Record<string, Option>;
}

const MANY = Infinity;
/** Options of every command. */
export const EVERYWHERE: Record<string, Option> = {
	json: { about: 'print the answer as JSON, on one line' },
	folder: { value: 'folder', about: 'the joined folder the command is about, when it isn\'t clear from where you are' },
	chat: { value: 'id', about: 'which chat you are, so that your person can see what each made; needed only where your own program doesn\'t say (Claude Code, Codex, Copilot CLI and OpenCode do). Give the same with every command' },
	'chat-name': { value: 'name', about: 'what your person calls this chat, or what it is about; once is enough' },
	help: { about: 'what the command does' }
};

export const COMMANDS: Record<string, Command> = {
	join: {
		args: '[link] [folder]',
		takes: [0, 2],
		about: 'Joins with the link you were given, best handed over with --stdin (\`echo "<link>" | …\`): everyone on a machine can read a program\'s arguments. Starts syncing in the background. Downloads nothing. The folder is "vault" unless you name one; run it again in the same folder, or on a new machine, to carry on.',
		options: {
			stdin: { about: 'read the link, or its key alone, from standard input' },
			name: { value: 'name', about: 'what to call this machine (its host name otherwise)' },
			'use-existing': { about: 'join in a folder that has files in it; those then go to the vault' },
			'no-watch': { about: 'sync only while a command runs, not in the background' },
			'max-file': { value: 'MB', about: 'the largest file to send (100 MB otherwise)' }
		}
	},
	ls: {
		args: '[folder]',
		takes: [0, 1],
		about: 'Lists what is in the vault, without downloading it.',
		options: { deep: { about: 'everything below the folder too' }, properties: { about: 'each note\'s properties (frontmatter) too' } }
	},
	add: { args: '<folder or file>…', takes: [1, MANY], about: 'Downloads folders or files, and keeps them in step from now on. `.` is everything you may see.' },
	drop: { args: '<folder or file>…', takes: [1, MANY], about: 'Removes them from this machine and stops keeping them. Never deletes anything in the vault.' },
	status: { args: '', takes: [0, 0], about: 'Says what this machine keeps, what isn\'t on the server yet and why, and which folders you may use. If you\'re given Private files, `--json` also says as `closedToOthers` whether every folder you may write in is closed to everybody else. That holds for the moment it\'s said: ask again before you rely on it, and take it for no when it isn\'t there.' },
	flush: {
		args: '',
		takes: [0, MANY],
		about: 'Sends everything, and succeeds only when all of it is on the server. Run it before you say you\'re done. A new file can be read by everyone who can see its folder, whatever it was copied from.',
		options: { 'allow-delete': { value: 'file', many: true, follow: true, about: 'when files are missing here and held back (`oxidian status` names them; a few are deleted from the vault without asking): delete these, and no others; more of them can follow' }, 'allow-deletes': { about: 'also delete from the vault what was deleted here, however much it is' }, 'allow-moves': { about: 'also move the files of a moved folder that aren\'t on this machine' }, 'allow-new': { value: 'file', many: true, about: 'also send these files as new ones, though they may be one that went missing here or hold a part of it; more of them can follow' }, wait: { value: 'seconds', about: 'how long to wait for files something still writes to (30 otherwise)' } }
	},
	claim: { args: '<folder>', takes: [1, 1], about: 'Keeps other agents from changing a folder while you work in it. People always can. It frees itself 5 minutes after this machine stops syncing.' },
	release: { args: '<folder>', takes: [1, 1], about: 'Gives a claimed folder back.' },
	lane: {
		args: 'open <name> --base <folder> | list | take|remove [lane] <file>… | diff|merge [lane] [file]… | discard [lane]',
		takes: [1, MANY],
		about: 'Proposes changes to a folder in a folder of their own: `open` a lane, `take` the files you will change, change the copies in the lane\'s folder, `diff` them with the base, `merge` them into it (or let your person do that), or `discard` them.',
		options: {
			base: { value: 'folder', about: 'open: the folder the lane changes' },
			in: { value: 'name', about: 'open: the hidden folder in the base to put it in (.scratch), when you were given that' },
			'go-on': { about: 'go on in a lane though another chat opened it: `open` by its name, everything else by its id' },
			lane: { value: 'name or id', about: 'which lane: the name of one of yours, or the id of any (`list` shows them)' },
			keep: { value: 'file=lane|base', about: 'merge: for a file changed on both sides, whose version stands', many: true }
		}
	},
	watch: { args: '', takes: [0, 0], about: 'Starts syncing in the background, if it isn\'t.' },
	stop: { args: '', takes: [0, 0], about: 'Stops syncing in the background. Commands still work.' },
	leave: { args: '', takes: [0, 0], about: 'Sends everything, then forgets the vault and its key on this machine. The files stay.', options: { force: { about: 'leave even if not everything could be sent' } } },
	log: { args: '', takes: [0, 0], about: 'Shows the last lines the background process wrote.', options: { lines: { value: 'n', about: 'how many (40 otherwise)' } } },
	mcp: { args: '[link]', takes: [0, 1], about: 'Serves the vault as MCP tools over standard input and output, for an agent that starts its tools as programs.' },
	help: { args: '[command]', takes: [0, 1], about: 'Shows this, or more about one command.' }
};

/** A command line taken apart. */
export interface Asked {
	command: string;
	args: string[];
	options: Record<string, string | true | string[]>;
}

/**
 * @description Reads the program's arguments (without the runtime and the file). Options may stand anywhere, as `--name
 *   value` or `--name=value`; everything after `--` is an argument.
 * @throws Failure `usage`, naming what was wrong. A link's key is never repeated in it
 */
export function readArgs(argv: readonly string[]): Asked {
	const args: string[] = [];
	const options: Asked['options'] = {};
	const given: [name: string, value: string | undefined][] = [];
	/** Options that came after an argument of the command's own. */
	const late = new Set<string>();
	const rest = [...argv];
	while (rest.length) {
		const arg = rest.shift()!;
		if (arg === '--') args.push(...rest.splice(0));
		else if (arg === '-h') given.push(['help', undefined]);
		else if (arg.startsWith('--')) {
			const equals = arg.indexOf('=');
			const name = arg.slice(2, equals < 0 ? undefined : equals);
			// Whether the next argument is its value is known once the command is; it can only be the command's own option. Another
			// option isn't one: `--allow-new --json` names no file. (`--allow-new=--json` does.)
			const takes = [...Object.values(COMMANDS).map((c) => c.options?.[name]), EVERYWHERE[name]].some((o) => o?.value);
			const value = equals >= 0 ? arg.slice(equals + 1) : takes && !rest[0]?.startsWith('--') ? rest.shift() : undefined;
			if (args.length > 1 && !given.some(([before]) => before === name)) late.add(name);
			given.push([name, value]);
		} else args.push(arg);
	}

	const command = args.shift() ?? (given.some(([name]) => name === 'version') ? 'version' : 'help');
	if (command === 'version') return { command, args: [], options };
	const known = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
	if (!known) throw usage(`There is no command "${command.replace(/#.*/, '').slice(0, 40)}".`, `The commands are: ${Object.keys(COMMANDS).join(', ')}.`);
	for (const [name, value] of given) {
		const option = { ...EVERYWHERE, ...known.options }[name];
		if (!option) throw usage(`\`oxidian ${command}\` has no option --${name.slice(0, 40)}.`, `Run \`oxidian help ${command}\` to see what it takes.`);
		if (option.value && value === undefined) throw usage(`--${name} needs a value: --${name} <${option.value}>.`);
		if (!option.value && value !== undefined) throw usage(`--${name} takes no value.`);
		if (option.follow && late.has(name)) throw usage(`Name the ${option.value}s for --${name} after it, not before.`);
		if (option.many) options[name] = [...((options[name] as string[] | undefined) ?? []), value!];
		else options[name] = value ?? true;
	}
	// It runs for as long as its agent does, its arguments there for everyone on the machine to read.
	if (command === 'mcp' && args.some((arg) => arg.includes('oxw1.'))) throw usage('`oxidian mcp` takes no key as an argument: everyone on this machine could read it for as long as it runs.', `Put the link, or its key, in the environment variable ${KEY_VARIABLE} of the program that starts it; or join first, and leave the link out.`);
	if (!options.help && (args.length < known.takes[0] || args.length > known.takes[1]))
		throw usage(args.length < known.takes[0] ? `\`oxidian ${command}\` needs ${known.args || 'nothing more'}.` : `\`oxidian ${command}\` got ${args.length} arguments; it takes ${known.takes[1]}.`, `Usage: oxidian ${command} ${known.args}`.trimEnd());
	return { command, args, options };
}

/** A number an option was given, within its bounds. */
export function numberOf(options: Asked['options'], name: string, min: number, max: number): number | undefined {
	const text = options[name];
	if (text === undefined) return undefined;
	const n = Number(text);
	if (typeof text !== 'string' || text.trim() === '' || !Number.isFinite(n) || n < min || n > max) throw usage(`--${name} must be a number from ${min} to ${max}.`);
	return n;
}

/**
 * @description A path as the vault names it, from what someone typed: a path in the vault (`Projects/Site`), or one on
 *   the disk that leads into the synced folder (`vault/Projects/Site` from beside it, an absolute one, or from inside it one
 *   that starts at `.`: `.` there is the folder the caller stands in).
 * @param folder - the synced folder
 * @param cwd - where the caller stands
 * @returns '' for the whole vault (`.` in the synced folder itself, or outside it)
 * @throws Failure `usage` for one that leads out of it
 */
export function vaultPath(typed: string, folder: string, cwd: string): string {
	const wrong = () => usage(`"${typed}" isn't a path in the vault.`, 'Name files and folders as `oxidian ls` does, for example Projects/Site.');
	const onDisk = resolve(cwd, typed);
	let path = typed;
	if (isAbsolute(typed)) {
		if (!inside(onDisk, folder)) throw wrong();
		path = relative(folder, onDisk);
	} else if (inside(cwd, folder) ? /^\.\.?([\\/]|$)/.test(typed) : inside(onDisk, folder)) {
		if (!inside(onDisk, folder)) throw wrong();
		path = relative(folder, onDisk);
	}
	const clean = (sep === '\\' ? path.replaceAll('\\', '/') : path).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
	if (clean === '' || clean === '.') return '';
	if (parse(VaultPathSchema, clean) === null) throw wrong();
	return clean;
}
