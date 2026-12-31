import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { call, holderOf, Lock, pastRemoval, type Holder } from './control';
import { Failure } from './failure';
import { join as joinWorkspace } from './join';
import { clearLeftovers, currentState, findJoined, hasOwnFolder, markFolder, newStateId, removeState, saveState, stateDir, stateOf, stateRoot, worksFrom, type State } from './state';

let base: string;
/** What says where the state folder is. */
const HOME = process.platform === 'win32' ? 'LOCALAPPDATA' : 'XDG_STATE_HOME';
const before = process.env[HOME];
beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-state-')));
	process.env[HOME] = join(base, 'state');
});
afterEach(async () => {
	if (before === undefined) delete process.env[HOME];
	else process.env[HOME] = before;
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
	await markFolder(state);
	return state;
}
const code = (run: Promise<unknown>) =>
	run.then(
		(v) => (v as State | null)?.id ?? v,
		(e: unknown) => (e instanceof Failure ? `${e.exit} ${e.code}` : String(e))
	);

describe('joined folders', () => {
	test('two processes work from the same only when nothing at all of their states differs, nor the program', async () => {
		const state = await joined('vault');
		const same = worksFrom(state, '/oxidian.mjs');
		// However it was put together, and with what isn't there said or not.
		expect(worksFrom({ ...Object.fromEntries(Object.entries(state).reverse()), adopt: undefined } as unknown as State, '/oxidian.mjs')).toBe(same);
		const others: Partial<State>[] = [
			{ folder: '/other' },
			{ secret: 't'.repeat(43) },
			{ machine: 'other' },
			{ device: { ...state.device, deviceId: 'e' } },
			{ adopt: 'd' },
			{ joinedEmpty: true },
			{ fileMax: 1 },
			{ watch: true },
			{ self: { ...state.self, folders: [{ path: 'Site', level: 'read' }] } }
		];
		for (const other of others) expect([other, worksFrom({ ...state, ...other }, '/oxidian.mjs')]).not.toEqual([other, same]);
		expect(worksFrom(state, '/other.mjs')).not.toBe(same);
		expect(same).not.toContain(SECRET);
		for (const name of ['HTTP_PROXY', 'https_proxy', 'ALL_PROXY', 'no_proxy']) {
			const was = process.env[name];
			process.env[name] = 'http://somebody:login@another:1';
			expect([name, worksFrom(state, '/oxidian.mjs')]).not.toEqual([name, same]);
			if (was === undefined) delete process.env[name];
			else process.env[name] = was;
		}
		expect(worksFrom(state, '/oxidian.mjs')).toBe(same);
	});

	test('the state is where each system keeps such things, and the key only there', async () => {
		expect(stateRoot({ XDG_STATE_HOME: join(base, 'x') }, 'linux', '/home/a')).toBe(join(base, 'x', 'oxidian'));
		expect(stateRoot({ XDG_STATE_HOME: 'relative' }, 'linux', '/home/a')).toBe(join('/home/a', '.local', 'state', 'oxidian'));
		expect(stateRoot({}, 'darwin', '/Users/a')).toBe(join('/Users/a', 'Library', 'Application Support', 'oxidian'));
		// Never one that others may read: on Windows that follows from the folder, which only this one is known to keep.
		expect(stateRoot({ LOCALAPPDATA: join(base, 'l'), XDG_STATE_HOME: join(base, 'x') }, 'win32', 'C:\\Users\\a')).toBe(join(base, 'l', 'oxidian'));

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

	test('a folder that was deleted is found to be left, by its path or as the only one, and by nothing else', async () => {
		const a = await joined('a');
		await rm(a.folder, { recursive: true });
		expect(await code(findJoined(null, base))).toBe('3 not-joined');
		expect(await code(findJoined(null, base, true))).toBe(a.id);
		const b = await joined('b');
		// One that is there is meant before one that isn't.
		expect(await code(findJoined(null, base, true))).toBe(b.id);
		expect(await code(findJoined('a', base, true))).toBe(a.id);
		await rm(b.folder, { recursive: true });
		expect(await code(findJoined(null, base, true))).toBe('2 usage');
		expect(await code(findJoined('elsewhere', base, true))).toBe('3 not-joined');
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

describe('joining a folder', () => {
	test('of two that join at once, one marks the folder, and the other is told which', async () => {
		const one = await joined('vault');
		const two = { ...one, id: newStateId() };
		await saveState(two);
		expect(await markFolder(two)).toMatchObject({ id: one.id });
		// What a process saves later never takes the folder back.
		await saveState({ ...two, watch: true });
		expect(await stateOf(one.folder)).toMatchObject({ id: one.id });
		await removeState(two);
		expect(await stateOf(one.folder)).toMatchObject({ id: one.id });
		// A mark whose state is gone says nothing any more.
		await rm(stateDir(one.id), { recursive: true });
		await saveState(two);
		expect(await markFolder(two)).toBeNull();
		expect(await stateOf(two.folder)).toMatchObject({ id: two.id });
	});

	test.skipIf(process.platform !== 'win32')('forgetting a folder waits for a process that ended a moment ago to let go of it', async () => {
		const state = await joined('left');
		const child = Bun.spawn([process.execPath, '-e', 'console.log("here"); setTimeout(() => {}, 700)'], { cwd: stateDir(state.id), stdout: 'pipe', windowsHide: true });
		await child.stdout.getReader().read();
		await removeState(state);
		expect(await readdir(stateRoot())).toEqual([]);
		expect(await child.exited).toBe(0);
	}, 30_000);

	test('an `.oxidian` this machine didn\'t make is refused, and one that leads elsewhere always', async () => {
		const target = { server: 'https://s.example', vault: 'family', key: { agentId: 'aB3dE5gH7jK9', secret: SECRET } };
		const tried = (folder: string, useExisting = false) => joinWorkspace({ target, folder, version: '1', useExisting, chat: null }, async () => {}, async () => false).then(() => 'joined', (e: Failure) => `${e.code}: ${e.message}`);
		const planted = join(base, 'planted');
		await mkdir(join(planted, '.oxidian', 'trash'), { recursive: true });
		await writeFile(join(planted, '.oxidian', 'workspace.json'), JSON.stringify({ id: 'e'.repeat(20) }));
		await writeFile(join(planted, 'mine.txt'), 'x');
		expect(await tried(planted)).toContain('usage: ');
		expect(await tried(planted)).toContain('.oxidian folder this machine knows nothing of');
		const led = join(base, 'led');
		await mkdir(led);
		await symlink(join(planted, '.oxidian'), join(led, '.oxidian'), process.platform === 'win32' ? 'junction' : 'dir');
		expect(await tried(led, true)).toContain('is a link');
		expect(await code(hasOwnFolder(led))).toBe('2 usage');
	});

	test('a half-written state file is cleared away once it\'s old', async () => {
		const state = await joined('vault');
		const at = (name: string) => join(stateDir(state.id), name);
		await writeFile(at('state.json.aaa.new'), 'half');
		await writeFile(at('state.json.bbb.new'), 'half');
		const old = new Date(Date.now() - 3_600_000);
		await utimes(at('state.json.aaa.new'), old, old);
		await clearLeftovers(state.id);
		expect((await readdir(stateDir(state.id))).sort()).toEqual(['state.json', 'state.json.bbb.new']);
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
		const old = new Date(Date.now() - 60_000);
		await utimes(file(), old, old);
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

	test('one that can\'t be reached but still touches its lock lives; one that stopped is gone', async () => {
		// In another container: its number says nothing here, and its port isn't on this network.
		const there = { pid: process.pid, port: 1, token: 'x', kind: 'background', version: '1', space: 'elsewhere' };
		await writeFile(file(), JSON.stringify(there));
		const touching = setInterval(() => void utimes(file(), new Date(), new Date()).catch(() => undefined), 50);
		expect(await code(holderOf(dir, 2_000))).toBe('1 unreachable');
		expect(await code(Lock.take(dir, 'command', '1'))).toBe('1 unreachable');
		clearInterval(touching);
		await Bun.sleep(100);
		expect(await holderOf(dir, 500)).toBeNull();
	});

	test('a holder touches its lock while it works, and is told when another took it', async () => {
		const lock = await taken('background');
		const old = new Date(Date.now() - 60_000);
		await utimes(file(), old, old);
		await Bun.sleep(4_600);
		expect(Date.now() - (await stat(file())).mtimeMs).toBeLessThan(10_000);
		const lost = new Promise<string>((resolve) => (lock.onLost = () => resolve('lost')));
		await writeFile(file(), JSON.stringify({ ...lock.holder, token: 'other' }));
		expect(await Promise.race([lost, Bun.sleep(8_000)])).toBe('lost');
		await lock.release();
		expect(await readFile(file(), 'utf8')).toContain('other');
	}, 20_000);

	test('what took the port of a process that died is given no secret, and isn\'t believed', async () => {
		const heard: string[] = [];
		const impostor = createServer((socket) =>
			socket.on('data', (d) => {
				heard.push(d.toString());
				const { nonce, proof } = JSON.parse(d.toString()) as { nonce: string; proof: string };
				const body = JSON.stringify({ ok: true, value: 'all sent' });
				socket.end(`${JSON.stringify({ body, proof, nonce, token: 'x' })}\n`);
			})
		);
		await new Promise<void>((resolve) => impostor.listen(0, '127.0.0.1', resolve));
		const token = 'the-secret-of-the-one-that-died';
		const holder: Holder = { pid: 1, port: (impostor.address() as AddressInfo).port, token, kind: 'background', version: '1', space: '' };
		expect(await code(call(holder, 'flush', null))).toBe('1 gone');
		expect(heard.join()).toContain('flush');
		expect(heard.join()).not.toContain(token);
		impostor.close();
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
		const done: string[] = [];
		lock.serve(async (name, args) => {
			done.push(name);
			if (name === 'fail') throw new Failure(7, 'refused-it', 'No.', 'Ask.');
			return { name, args };
		});
		expect(await call<object>(lock.holder, 'echo', { a: [1] })).toEqual({ name: 'echo', args: { a: [1] } });
		expect(await call(lock.holder, 'fail', null).catch((e: Failure) => e.json)).toEqual({ ok: false, exit: 7, code: 'refused-it', message: 'No.', hint: 'Ask.' });
		expect(await code(call({ ...lock.holder, token: 'x'.repeat(lock.holder.token.length) }, 'echo', null))).toBe('1 gone');
		// What a browser would send, and a call from someone who doesn't know the secret: neither answered nor done.
		const said = async (line: string) => new Promise<string>((resolve) => {
			const socket = createConnection({ host: '127.0.0.1', port: lock.holder.port });
			let text = '';
			socket.on('data', (d) => (text += d.toString()));
			socket.on('close', () => resolve(text));
			socket.write(line);
		});
		done.length = 0;
		expect(await said('POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n{"call":"echo"}')).toBe('');
		const body = JSON.stringify({ call: 'echo', args: null });
		for (const proof of ['', 'x'.repeat(44), undefined]) expect(await said(`${JSON.stringify({ nonce: 'n', body, proof })}\n`)).toBe('');
		expect(done).toEqual([]);
		await lock.release();
	});
});
