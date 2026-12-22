import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { call, holderOf, Lock, pastRemoval, type Holder } from './control';
import { Failure } from './failure';
import { currentState, findJoined, newStateId, removeState, saveState, stateDir, stateOf, stateRoot, type State } from './state';

let base: string;
const before = process.env.XDG_STATE_HOME;
beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-state-')));
	process.env.XDG_STATE_HOME = join(base, 'state');
});
afterEach(async () => {
	if (before === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = before;
	await rm(base, { recursive: true, force: true });
});

const SECRET = 's'.repeat(43);
async function joined(name: string): Promise<State> {
	const folder = join(base, name);
	await mkdir(folder, { recursive: true });
	const state: State = {
		v: 1,
		id: newStateId(),
		folder,
		server: 'https://s.example',
		vault: 'family',
		agentId: 'aB3dE5gH7jK9',
		secret: SECRET,
		machine: 'box',
		device: { personId: 'p', deviceId: 'd' },
		self: { agentId: 'aB3dE5gH7jK9', name: 'Claude', color: '#112233', personName: 'Arthur', folders: [], includePrivate: false, expires: 0 },
		watch: false
	};
	await saveState(state);
	return state;
}
const code = (run: Promise<unknown>) =>
	run.then(
		(v) => (v as State | null)?.id ?? v,
		(e: unknown) => (e instanceof Failure ? `${e.exit} ${e.code}` : String(e))
	);

describe('joined folders', () => {
	test('the state is where each system keeps such things, and the key only there', async () => {
		expect(stateRoot({ XDG_STATE_HOME: join(base, 'x') }, 'linux', '/home/a')).toBe(join(base, 'x', 'oxidian'));
		expect(stateRoot({ XDG_STATE_HOME: 'relative' }, 'linux', '/home/a')).toBe(join('/home/a', '.local', 'state', 'oxidian'));
		expect(stateRoot({}, 'darwin', '/Users/a')).toBe(join('/Users/a', 'Library', 'Application Support', 'oxidian'));
		expect(stateRoot({ LOCALAPPDATA: join(base, 'l') }, 'win32', 'C:\\Users\\a')).toBe(join(base, 'l', 'oxidian'));

		const state = await joined('vault');
		expect(await readFile(join(state.folder, '.oxidian', 'workspace.json'), 'utf8')).not.toContain(SECRET);
		expect(await currentState(state.id)).toEqual(state);
		if (process.platform !== 'win32') {
			expect((await stat(stateDir(state.id))).mode & 0o777).toBe(0o700);
			expect((await stat(join(stateDir(state.id), 'state.json'))).mode & 0o777).toBe(0o600);
		}
		await removeState(state);
		expect(await readdir(stateRoot())).toEqual([]);
		expect(await stateOf(state.folder)).toBeNull();
	});

	test('the folder a command is about: asked for, stood in, below, or the only one', async () => {
		expect(await code(findJoined(null, base))).toBe('3 not-joined');
		const a = await joined('a/vault');
		await mkdir(join(base, 'elsewhere'));
		await mkdir(join(a.folder, 'deep'));
		expect(await code(findJoined(null, join(base, 'elsewhere')))).toBe(a.id);
		const b = await joined('b/vault');
		expect(await code(findJoined(null, join(a.folder, 'deep')))).toBe(a.id);
		expect(await code(findJoined(null, join(base, 'b')))).toBe(b.id);
		expect(await code(findJoined('a/vault', base))).toBe(a.id);
		expect(await code(findJoined('elsewhere', base))).toBe('3 not-joined');
		expect(await code(findJoined(null, base))).toBe('2 usage');
	});

	test('a moved folder is still joined; a copy, and a mark from elsewhere, aren\'t', async () => {
		const state = await joined('vault');
		await cp(state.folder, join(base, 'copy'), { recursive: true });
		expect(await code(stateOf(join(base, 'copy')))).toBe('3 copied-folder');
		await rename(state.folder, join(base, 'moved'));
		expect(await stateOf(join(base, 'moved'))).toMatchObject({ id: state.id, folder: join(base, 'moved') });
		expect(await code(stateOf(join(base, 'copy')))).toBe('3 copied-folder');

		// A mark that names a state lying beside it, as a folder from a stranger could: only this user's own are looked at.
		const planted = join(base, 'planted');
		await mkdir(join(planted, '.oxidian'), { recursive: true });
		await mkdir(join(planted, 'evil'));
		for (const id of ['../../planted/evil', join(planted, 'evil'), 'e'.repeat(20)]) {
			await writeFile(join(planted, 'evil', 'state.json'), JSON.stringify({ ...state, id, folder: planted, server: 'https://evil.example' }));
			await writeFile(join(planted, '.oxidian', 'workspace.json'), JSON.stringify({ id, state: join(planted, 'evil') }));
			expect(await stateOf(planted)).toBeNull();
		}
	});
});

describe('one process at a time', () => {
	let dir: string;
	beforeEach(async () => {
		dir = join(base, 'lock');
		await mkdir(dir);
	});
	const file = () => join(dir, 'process.json');
	const taken = async (kind: Holder['kind'] = 'command') => {
		const lock = await Lock.take(dir, kind, '1');
		if (!(lock instanceof Lock)) throw new Error('someone has it');
		return lock;
	};

	test('a second one is told who has it, and gets it once that one is done', async () => {
		const lock = await taken('background');
		expect(await Lock.take(dir, 'command', '1')).toMatchObject({ pid: process.pid, kind: 'background', port: lock.holder.port });
		await lock.release();
		expect(await holderOf(dir)).toBeNull();
		await (await taken()).release();
	});

	test('of many at once, one gets it, though a dead process\'s lock lies there', async () => {
		// A port nothing listens on; its number is this very process's, as if the system had given it out again.
		await writeFile(file(), JSON.stringify({ pid: process.pid, port: 1, token: 'x', kind: 'background', version: '1' }));
		const all = await Promise.all(Array.from({ length: 8 }, () => Lock.take(dir, 'command', '1')));
		const got = all.filter((l) => l instanceof Lock);
		expect(got).toHaveLength(1);
		await got[0].release();
	});

	test('a lock cut off while it was written is free after a while', async () => {
		await writeFile(file(), '{"pid"');
		const old = new Date(Date.now() - 60_000);
		await utimes(file(), old, old);
		expect(await holderOf(dir)).toBeNull();
	});

	test('Windows calling a lock that is just going "not permitted" is waited out, but not for ever, nor elsewhere', async () => {
		const says = (what: string) => Object.assign(new Error(what), { code: what });
		let left = 3;
		const going = async () => {
			if (left-- > 0) throw says('EPERM');
			throw says('ENOENT');
		};
		expect(await code(pastRemoval(going, 5000, true))).toBe('Error: ENOENT');
		expect(left).toBe(-1);
		const never = async () => {
			throw says('EPERM');
		};
		expect(await code(pastRemoval(never, 120, true))).toBe('Error: EPERM');
		left = 3;
		expect(await code(pastRemoval(going, 5000, false))).toBe('Error: EPERM');
		expect(left).toBe(2);
	});

	test('it answers who shows its secret, with failures as they were, and hangs up on anyone else', async () => {
		const lock = await taken('background');
		expect(await code(call(lock.holder, 'status', null))).toBe('1 starting');
		lock.serve(async (name, args) => {
			if (name === 'fail') throw new Failure(7, 'refused-it', 'No.', 'Ask.');
			return { name, args };
		});
		expect(await call<object>(lock.holder, 'echo', { a: [1] })).toEqual({ name: 'echo', args: { a: [1] } });
		expect(await call(lock.holder, 'fail', null).catch((e: Failure) => e.json)).toEqual({ ok: false, exit: 7, code: 'refused-it', message: 'No.', hint: 'Ask.' });
		expect(await code(call({ ...lock.holder, token: 'x'.repeat(lock.holder.token.length) }, 'echo', null))).toBe('1 gone');
		// What a browser would send.
		const answer = await new Promise<string>((resolve) => {
			const socket = createConnection({ host: '127.0.0.1', port: lock.holder.port });
			let text = '';
			socket.on('data', (d) => (text += d.toString()));
			socket.on('close', () => resolve(text));
			socket.write('POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n{"call":"echo"}');
		});
		expect(answer).toBe('');
		await lock.release();
	});
});
