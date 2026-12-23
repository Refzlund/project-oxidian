import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '@oxidian/protocol';
import { allSent, atWork, cameBy, chatOf, QUIET_MS, someQuiet } from './chats';
import { Failure } from './failure';
import { newStateId, stateDir } from './state';

let base: string;
/** The state folder of a joined folder. */
let id: string;
const HOME = process.platform === 'win32' ? 'LOCALAPPDATA' : 'XDG_STATE_HOME';
const before = process.env[HOME];
beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-chats-')));
	process.env[HOME] = base;
	id = newStateId();
	await mkdir(stateDir(id), { recursive: true });
});
afterEach(async () => {
	if (before === undefined) delete process.env[HOME];
	else process.env[HOME] = before;
	await rm(base, { recursive: true, force: true });
});

const T = Date.now();
const HOUR = 3_600_000;
const ids = async () => (await atWork(id)).chats.map((c) => c.id);

test('a chat is the one its program names, or the one it says it is; never one made up', () => {
	const claude = { CLAUDE_CODE_SESSION_ID: '840c0fe9-5665', CODEX_THREAD_ID: '' };
	expect(chatOf({}, claude)).toEqual({ id: '840c0fe9-5665' });
	// In the cloud: the one that stays the same on every machine, as the session's address has it.
	expect(chatOf({}, { ...claude, CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_01AbC' })).toEqual({ id: 'session_01AbC' });
	expect(chatOf({}, { CODEX_THREAD_ID: 'thread-1' })).toEqual({ id: 'thread-1' });
	expect(chatOf({ chat: 'mine', 'chat-name': ' Tidy\nthe notes ' }, claude)).toEqual({ id: 'mine', name: 'Tidy the notes' });
	expect(chatOf({ 'chat-name': 'Tidy' }, claude)).toEqual({ id: '840c0fe9-5665', name: 'Tidy' });
	for (const nobody of [{}, { CLAUDE_CODE_SESSION_ID: ' ' }, { CLAUDE_CODE_SESSION_ID: '--' }]) expect(chatOf({}, nobody)).toBeNull();
	// A stranger's text: nothing of it ends a line, a command or a path.
	expect(chatOf({}, { CODEX_THREAD_ID: '../a b\n$(x)' })).toEqual({ id: '..-a-b---x-' });
	const bads: Record<string, string>[] = [{ chat: '???' }, { chat: '' }, { chat: 'a', 'chat-name': '\u202e' }, { 'chat-name': 'Tidy' }];
	for (const bad of bads) expect(() => chatOf(bad, {})).toThrow(Failure);
});

test('everybody who ran a command is named, the latest last, with the name they gave once', async () => {
	expect(await atWork(id)).toEqual({ chats: [], unnamed: false });
	await cameBy(id, { id: 'a', name: 'First' }, T - 3_000);
	await cameBy(id, { id: 'b' }, T - 2_000);
	await cameBy(id, null, T - 1_500);
	await cameBy(id, { id: 'a' }, T - 1_000);
	expect(await atWork(id)).toEqual({ chats: [{ id: 'b' }, { id: 'a', name: 'First' }], unnamed: true });
	await cameBy(id, { id: 'b', name: 'Second' }, T);
	expect((await atWork(id)).chats).toEqual([{ id: 'a', name: 'First' }, { id: 'b', name: 'Second' }]);
	// Ids no file could be named after, or that some disks take for the same.
	for (const odd of ['CON', 'a:b', 'A', '..']) await cameBy(id, { id: odd }, T + 1_000);
	expect((await ids()).sort()).toEqual(['..', 'A', 'CON', 'a', 'a:b', 'b']);
});

test('many that begin at once are all named, and one that was cut off while it was written is somebody', async () => {
	await Promise.all(Array.from({ length: 12 }, (_, i) => cameBy(id, { id: `chat-${i % 6}`, ...(i < 6 ? { name: `Name ${i}` } : {}) })));
	const { chats, unnamed } = await atWork(id);
	expect([chats.map((c) => c.name).sort(), unnamed]).toEqual([Array.from({ length: 6 }, (_, i) => `Name ${i}`), false]);
	await writeFile(join(stateDir(id), 'chats', `${'0'.repeat(32)}.json`), '{"id":"cu');
	expect(await atWork(id)).toMatchObject({ chats: { length: 6 }, unnamed: true });
});

test('more than one sign-in may name: the latest, and that there were others', async () => {
	for (let i = 0; i < LIMITS.agentChatsAtOnce + 2; i++) await cameBy(id, { id: `chat-${i}` }, T + i * 1_000);
	const { chats, unnamed } = await atWork(id);
	expect([chats.length, chats[0].id, chats.at(-1)?.id, unnamed]).toEqual([LIMITS.agentChatsAtOnce, 'chat-2', `chat-${LIMITS.agentChatsAtOnce + 1}`, true]);
});

test('one that is quiet for long stays named until everything is sent, and is back with its next command', async () => {
	await cameBy(id, { id: 'gone' }, T - QUIET_MS - HOUR);
	await cameBy(id, null, T - QUIET_MS - HOUR);
	await cameBy(id, { id: 'here' }, T - HOUR);
	expect(await someQuiet(id, T)).toBe(true);
	expect(await atWork(id)).toMatchObject({ chats: [{ id: 'gone' }, { id: 'here' }], unnamed: true });
	// Sent while it was hardly quiet: it may have gone on after.
	await allSent(id, T - 2 * HOUR);
	expect(await ids()).toEqual(['gone', 'here']);
	await allSent(id, T);
	expect(await atWork(id)).toEqual({ chats: [{ id: 'here' }], unnamed: false });
	expect(await someQuiet(id, T)).toBe(false);
	await cameBy(id, { id: 'gone' }, T);
	expect(await ids()).toEqual(['here', 'gone']);
});

test('what the server has forgotten by now is forgotten here, and a folder that was left isn\'t made again', async () => {
	await cameBy(id, { id: 'old' }, T - LIMITS.agentForgetMs - HOUR);
	await cameBy(id, { id: 'new' }, T);
	await allSent(id, T);
	expect(await readdir(join(stateDir(id), 'chats'))).toHaveLength(2);
	await rm(stateDir(id), { recursive: true });
	await cameBy(id, { id: 'late' });
	expect(await readdir(base).catch(() => [])).toEqual(['oxidian']);
	expect(await readdir(join(base, 'oxidian'))).toEqual([]);
});
