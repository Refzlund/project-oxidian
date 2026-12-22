/**
 * Smoke test of a running server (the released bundle under `wrangler dev`, or a deployed Worker):
 * claim it from its setup page, pair a second device, sync a note and a binary through it, and have the `oxidian`
 * program it hands out join a workspace under Node.
 *
 *   bun scripts/smoke.ts http://127.0.0.1:8799
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentApi, claimInvite, generateKeys, keysFrom, MemoryFs, MemoryStore, setupVault, SyncEngine, type DeviceInfo, type SocketLike } from '@oxidian/sync-client';

const server = process.argv[2] ?? 'http://127.0.0.1:8799';
for (let i = 0; ; i++) {
	try {
		if ((await fetch(server + '/api/health')).ok) break;
	} catch {}
	if (i > 120) throw new Error('server not answering');
	await Bun.sleep(500);
}
console.log('health:', await (await fetch(server + '/api/health')).text());

const page = await (await fetch(server + '/')).text();
const link = /obsidian:\/\/oxidian-setup\?([^"<\s]+)/.exec(page)?.[1];
if (!link) throw new Error('no claim link on the setup page (already claimed?)');
const code = new URLSearchParams(link.replace(/&#38;/g, '&')).get('code')!;
console.log('setup page offers a claim code:', code.slice(0, 6) + '…');

function device(info: DeviceInfo, keys: ReturnType<typeof keysFrom>, name: string) {
	const fs = new MemoryFs();
	const engine = new SyncEngine({
		fs,
		store: new MemoryStore(),
		keys,
		device: info,
		fetch,
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		presence: { name, color: '#f0f' },
		chunking: { min: 4096, avg: 16384, max: 65536 }
	});
	return { fs, engine };
}

const k1 = keysFrom(await generateKeys());
const info1 = await setupVault(fetch, server, 'smoke', { claimCode: code, personName: 'Arthur', deviceName: 'Laptop' }, k1);
console.log('claimed; first admin', info1.personId);
const a = device(info1, k1, 'Laptop');
await a.engine.start();
const k2 = keysFrom(await generateKeys());
const info2 = await claimInvite(fetch, server, 'smoke', { code: await a.engine.api.invite('device'), deviceName: 'Phone' }, k2);
const b = device(info2, k2, 'Phone');
await b.engine.start();

const bytes = new Uint8Array(200_000).map((_, i) => (i * 7919) % 251);
a.fs.put('Hello.md', '# Hello from the bundled server\n');
a.fs.put('Pics/data.bin', bytes);
await a.engine.syncNow();
await b.engine.syncNow();
const ok1 = b.fs.text('Hello.md') === '# Hello from the bundled server\n';
const ok2 = Bun.deepEquals(b.fs.files.get('Pics/data.bin')?.bytes, bytes);
console.log('note reached the phone:', ok1, '| 200 KB binary reached the phone:', ok2);

const live = (await b.engine.openNote('Hello.md'))!;
const liveA = (await a.engine.openNote('Hello.md'))!;
liveA.text.insert(liveA.text.length, 'typed live\n');
const deadline = Date.now() + 5000;
while (!live.text.toString().includes('typed live') && Date.now() < deadline) await Bun.sleep(50);
console.log('live edit over the WebSocket:', live.text.toString().includes('typed live'), '| socket connected:', a.engine.connected && b.engine.connected);
live.close();
liveA.close();
const again = await fetch(`${server}/api/vaults/other/setup`, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ claimCode: code, personName: 'X', deviceName: 'Y', publicKey: await k2.publicKey() })
});
console.log('second claim refused:', again.status === 403);

// The program for agents, handed out by this very server: downloaded, checked, run, and used to join a workspace.
const program = await (await fetch(`${server}/agent/oxidian.mjs`)).text();
const how = await (await fetch(`${server}/agent/smoke`)).text();
const named = how.includes(new Bun.CryptoHasher('sha256').update(program).digest('hex'));
console.log('the program is handed out:', program.length, 'characters | the page names its hash:', named);
const box = await mkdtemp(join(tmpdir(), 'oxidian-smoke-'));
await Bun.write(join(box, 'oxidian.mjs'), program);
/** Runs the program with `--json` in its own folder, with a state folder of its own. */
const run = async (...args: string[]) => {
	const child = Bun.spawn(['node', 'oxidian.mjs', ...args, '--json'], { cwd: box, env: { ...process.env, XDG_STATE_HOME: join(box, 'state'), LOCALAPPDATA: join(box, 'state') }, stdout: 'pipe', stderr: 'inherit', windowsHide: true });
	return JSON.parse(await new Response(child.stdout).text()) as { ok: boolean; downloaded?: string[]; entries?: unknown[] };
};
const { key } = await new AgentApi(a.engine.api).create({ name: 'Smoke', folders: [{ path: 'Pics', level: 'edit' }] });
const joined = await run('join', `${server}/agent/smoke#${key}`, 'vault', '--no-watch');
// A new attachment is held from agents too, until its device has said what embeds it, and half a minute if it never does.
for (const until = Date.now() + 60_000; Date.now() < until && !(await run('ls', 'Pics')).entries?.length; ) {
	await a.engine.syncNow();
	await Bun.sleep(1000);
}
const added = await run('add', 'Pics');
await Bun.write(join(box, 'vault', 'Pics', 'from the agent.md'), 'made by a program\n');
const flushed = await run('flush');
await a.engine.syncNow();
const ok3 = named && joined.ok && added.downloaded?.length === 1 && flushed.ok && a.fs.text('Pics/from the agent.md') === 'made by a program\n';
console.log('an agent joined, fetched a file and sent one:', ok3);
if (!ok3) console.log(JSON.stringify({ joined, added, flushed, here: a.fs.text('Pics/from the agent.md') }, null, '\t'));
await rm(box, { recursive: true, force: true });

await a.engine.stop();
await b.engine.stop();
if (!ok1 || !ok2 || !ok3) process.exit(1);
