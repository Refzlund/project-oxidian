/*
	What the commands print without `--json`: plain lines, no colour, nothing drawn, as the reader is a program that reads
	text. Each answer's shape is in `index.ts`; nothing is said here that isn't in it.
*/
import { ERROR_MESSAGES, type AgentFolder, type LaneFile } from '@oxidian/protocol';
import { COMMANDS, EVERYWHERE, type Option } from './args';
import type { ClaimJson, DoneJson, FailureJson, FlushJson, HeldMove, JoinJson, KeepJson, LaneJson, ListJson, LogJson, PathWhy, StatusJson } from './index';
import { laneInFull } from './lanes';
import { count } from './machine';

/** Lines of a list shown before the rest is only counted; `--json` has them all. */
const SHOWN = 50;

function list(title: string, lines: readonly string[]): string[] {
	if (!lines.length) return [];
	const more = lines.length - SHOWN;
	return ['', `${title}:`, ...lines.slice(0, SHOWN).map((l) => `  ${l}`), ...(more > 0 ? [`  … and ${more} more (--json lists all)`] : [])];
}

const reasons = (items: readonly PathWhy[]): string[] => items.map(({ path, why }) => `${path}: ${why}`);
const folderText = (f: AgentFolder): string => `${f.path === '' ? 'the whole vault' : f.path} (${f.level === 'edit' ? 'read and write' : 'read only'})`;
/** Said only as far as it's true: what is left out is on this machine alone. */
const allThere = (leftOut: readonly PathWhy[]): string => `Everything here is on the server${leftOut.length ? ', except what is left out (below)' : ''}`;
/** Said only of an access that has an end. */
const until = (expires: string | null): string => (expires ? `, until ${expires.slice(0, 10)}` : '');

function size(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KB', 'MB', 'GB', 'TB'];
	let n = bytes / 1024;
	let i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/** Where a failure stands beside what was done, its sentences end what is printed. */
const ending = (o: { ok: true } | FailureJson): string[] => (o.ok ? [] : ['', o.message, ...(o.hint ? [o.hint] : [])]);

/** The hidden folders the access was given, and what that means. */
const hiddenLines = ({ hidden, hiddenExact }: Pick<JoinJson, 'hidden' | 'hiddenExact'>): string[] =>
	hidden?.length ? [`Hidden folders in those that you may use too, with everything in them: ${hidden.join(', ')}.${hiddenExact ? ' Files there are kept exactly as you write them, never merged.' : ''}`] : [];

/** Said only of an access that hasn't got them: it would look for a file it was told of, and find nothing. */
const privateLines = ({ includePrivate }: Pick<JoinJson, 'includePrivate'>): string[] => (includePrivate ? [] : ["Files marked Private aren't given to this access."]);

export function joinText(a: JoinJson): string[] {
	return [
		`${a.again ? 'Joined again' : 'Joined'}: "${a.workspace}", working for ${a.person}${until(a.expires)}.`,
		`The vault's folders appear in ${a.folder}.`,
		...list('You may use', a.folders.map(folderText)),
		...hiddenLines(a),
		...privateLines(a),
		'',
		a.again ? 'What this folder keeps is kept in step from here on.' : 'Nothing is downloaded yet. `oxidian ls` lists what is there, `oxidian add <folder>` downloads it and keeps it in step.',
		a.watching ? 'Changes go up by themselves in the background. Run `oxidian flush` before you say you\'re done.' : 'Nothing runs in the background: `oxidian flush` sends what you changed.',
		...(a.chat === null ? [`${a.person} can see what each chat made, but nothing here says which one you are: add \`--chat <id>\` to every command, always the same one.`] : [])
	];
}

export function listText(a: ListJson): string[] {
	if (!a.entries.length) return [a.path ? `Nothing is in ${a.path}.` : 'Nothing is there.'];
	return a.entries.flatMap((e) => {
		const about = [e.kind === 'folder' ? count(e.files ?? 0, 'file') : e.kind === 'note' ? 'note' : size(e.size ?? 0), ...(e.level === 'read' ? ['read only'] : []), ...(e.here ? ['here'] : [])];
		const line = `${e.path}${e.kind === 'folder' ? '/' : ''}  (${about.join(', ')})`;
		return e.properties && Object.keys(e.properties).length ? [line, `  ${JSON.stringify(e.properties)}`] : [line];
	});
}

export function keepText(a: KeepJson): string[] {
	const names = a.paths.map((p) => p || 'the whole vault').join(', ');
	return [
		...(a.downloaded.length ? [`Downloaded ${count(a.downloaded.length, 'file')}; ${names} is kept in step from now on.`] : []),
		...(a.removed.length ? [`Removed ${count(a.removed.length, 'file')} from this machine; they are still in the vault.`] : []),
		...(!a.downloaded.length && !a.removed.length ? [`${names}: nothing to do here.`] : []),
		...list('Still here', reasons(a.left)),
		...list('In the vault, but not here', reasons(a.missing)),
		...list('Moved or deleted, and not missing', reasons(a.movedOrDeleted ?? [])),
		...ending(a)
	];
}

export function flushText(a: FlushJson): string[] {
	return [
		...(a.ok ? [`${allThere(a.leftOut)}${a.sent ? ` (${count(a.sent, 'file')} sent just now)` : ''}.`] : []),
		...list('Can\'t go to the vault as it is', reasons(a.refused)),
		...list('Not sent yet', reasons(a.waiting)),
		...list('Left out, and so only on this machine', reasons(a.leftOut)),
		...moveLines(a.moves),
		...list('Named with --allow-delete, but not missing here, so nothing was done', a.notMissing ?? []),
		...conflictLines(a.conflicts),
		...ending(a)
	];
}

const moveLines = (moves: readonly HeldMove[]): string[] => list('Moved here, not in the vault', moves.map((m) => `${m.from} to ${m.to}: ${count(m.others, 'file')} in it ${m.others === 1 ? 'isn\'t' : 'aren\'t'} on this machine`));

const conflictLines = (conflicts: readonly { path: string; copy: string }[]): string[] =>
	list('Changed in the vault too; look at both and keep what is right', conflicts.map((c) => `${c.path} (the vault's), ${c.copy} (from here)`));

const CONNECTION: Record<StatusJson['connection'], string> = {
	live: 'connected: changes go both ways at once',
	polling: 'connected without a live socket: changes made elsewhere arrive within a minute',
	idle: 'the server answers; nothing runs in the background (`oxidian watch` starts it)',
	offline: 'the server can\'t be reached; changes here wait'
};

/** Said only while something of what is kept here is still to come, or may be. */
const toComeLines = ({ toCome }: Pick<StatusJson, 'toCome'>): string[] => {
	if (toCome === undefined) return [];
	if (toCome === null) return ['Some files of what is kept here may not have come down yet: the server hasn\'t said which are missing. It is asked again at every sync (`oxidian flush` does one now).'];
	return [`Not here yet: ${count(toCome, 'file')} of what is kept here, which the server didn't give. Tried again at every sync (\`oxidian flush\` does one now).`];
};

export function statusText(a: StatusJson): string[] {
	const unsent = a.waiting.length + a.refused.length;
	return [
		`Access "${a.workspace}" on ${a.server}${until(a.expires)}.`,
		`Folder: ${a.folder}`,
		`Server: ${CONNECTION[a.connection]}.`,
		unsent || a.deletesHeld || a.moves.length
			? `Not on the server: ${[unsent ? count(unsent, 'file') : '', a.deletesHeld ? `${count(a.deletesHeld, 'file')} missing here and not deleted there` : '', a.moves.length ? `${count(a.moves.length, 'folder')} moved here` : ''].filter(Boolean).join('; ')}.` : `${allThere(a.leftOut)}.`,
		...toComeLines(a),
		...(a.newer ? [`The server has a newer oxidian (${a.newer}; this is ${a.version}): fetch it again, as the last line here says.`] : []),
		...list('Kept here', a.kept.map((k) => `${k.path || 'the whole vault'} (${count(k.files, 'file')}, ${size(k.bytes)})`)),
		...list('You may use', a.folders.map(folderText)),
		...hiddenLines(a),
		...privateLines(a),
		...list('Not sent yet', reasons(a.waiting)),
		...list('Can\'t go to the vault as it is', reasons(a.refused)),
		...list('Left out, and so only on this machine', reasons(a.leftOut)),
		...list('Missing here, and not deleted in the vault', a.missing ?? []),
		...moveLines(a.moves),
		...conflictLines(a.conflicts),
		...list('Claimed folders', a.claims.map((c) => `${c.folder}: ${c.mine ? 'this machine' : `${c.name} (${c.machine})`}, until ${new Date(c.until).toISOString()}`))
	];
}

export function claimText(a: ClaimJson): string[] {
	if ('released' in a) return [`${a.released} is free again.`];
	return [`${a.claim.folder} is yours: other agents can't change it.`, a.kept ? 'It stays yours while syncing runs in the background; `oxidian release` gives it back.' : `Nothing renews it without the background process, so it frees itself at ${new Date(a.claim.until).toISOString()}.`];
}

const laneFile = (f: LaneFile): string => `${f.path}: ${f.change}${f.state === 'ready' ? '' : f.state === 'same' ? ', the same as the base by now' : f.blocked ? `, can't be merged. ${ERROR_MESSAGES[f.blocked]}` : ', changed in the base too (conflict)'}`;

export function laneText(a: LaneJson): string[] {
	if ('discarded' in a) return [`Discarded: lane ${laneInFull(a.lane)}. ${a.lane.base} is as it was.`];
	if ('lanes' in a && a.opened !== undefined) {
		const [{ name, base, folder }] = a.lanes;
		return [`Lane "${name}" is open: it changes ${base}, and its files are in ${folder}.`, `On this machine that is ${a.opened}`, `\`oxidian lane take "${name}" <file in ${base}>\` puts a file there to change it; a new file goes there too, by the path it should have in ${base}.`];
	}
	if ('lanes' in a) return a.lanes.length ? a.lanes.map((l) => `${laneInFull(l)} (${count(l.files, 'file')})`) : ['No lane is open.'];
	if ('files' in a) return [`Lane "${a.lane.name}": changes ${a.lane.base}, in ${a.lane.folder}.`, ...(a.files.length ? a.files.map((f) => `  ${laneFile(f)}`) : ['  Nothing is changed yet.'])];
	return [
		a.merged.length ? `Merged ${count(a.merged.length, 'file')} into ${a.lane.base}, of lane ${laneInFull(a.lane)}.` : `Nothing was merged of lane ${laneInFull(a.lane)}.`,
		...list('Changed on both sides', a.conflicts.map(laneFile)),
		...list('Changed while this ran, and left as they are; merge again', a.changed.map(laneFile)),
		...list('For your person to merge', a.refused),
		...ending(a)
	];
}

export const doneText = (a: DoneJson): string[] => [a.watching ? `${a.folder} syncs in the background.` : `Nothing syncs ${a.folder} in the background now.`];
export const logText = (a: LogJson): string[] => (a.lines.length ? a.lines : ['Nothing was written yet.']);
export const failureText = (f: FailureJson): string[] => [f.message, ...(f.hint ? [f.hint] : [])];

// ── Help ──

const optionLines = (options: Record<string, Option>): string[] => {
	const names = Object.entries(options).map(([name, o]) => [`--${name}${o.value ? ` <${o.value}>` : ''}`, o.about] as const);
	const width = Math.max(...names.map(([n]) => n.length));
	return names.map(([n, about]) => `  ${n.padEnd(width)}  ${about}`);
};

const EXITS = 'Exit codes: 0 done, 1 failed, 2 wrong command, 3 not joined, 4 the access ended or its key changed, 5 not everything is on the server, 6 server out of reach, 7 refused, 8 held back until you say it was meant (many files missing here, or a folder moved), 9 this machine is in the way (a full disk, a file it may not use).';

export function helpText(command: string | null, version: string): string[] {
	if (command !== null) {
		const c = COMMANDS[command];
		return [`Usage: oxidian ${command} ${c.args}`.trimEnd(), '', c.about, '', ...optionLines({ ...c.options, ...EVERYWHERE })];
	}
	const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
	return [
		`oxidian ${version}: part of an Obsidian vault as ordinary files, kept in step with its Oxidian server.`,
		'',
		...Object.entries(COMMANDS).map(([name, c]) => `  ${name.padEnd(width)}  ${c.about.split(/(?<=\.) /)[0]}`),
		'',
		'`oxidian help <command>` says more about one. Every command takes --json, --folder <folder> and --chat <id>.',
		'Start it from beside the joined folder, never from inside: Bun runs what a bunfig.toml in the folder you stand in says, and files there may be from others.',
		'Work on the files as you would on any others. A file goes up once nothing has written to it for 2 seconds.',
		'What the vault should never get, list in .oxidianignore at the top of the folder, written like a .gitignore.',
		EXITS
	];
}
