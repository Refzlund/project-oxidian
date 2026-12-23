import { claimInvite, generateKeys, keysFrom, type DeviceInfo, type SocketLike } from '@oxidian/sync-client';
import { expect } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/*
	──────────────────────────────
	   A file saved while sync is busy with it
	──────────────────────────────
	Two people with one file, and a network that lets a test save it at a chosen moment of a transfer.
*/

/** A network a test can act on: at each chunk that comes down, and at each commit before and after it goes up. */
export class WatchedNet {
	/** Chunks asked for, by hash, in order. */
	readonly asked: string[] = [];
	/** Runs as each chunk arrives, before the device has it, with how many were asked for so far. */
	onChunk: ((n: number) => Promise<void> | void) | null = null;
	/** Runs with the address of each request, before the server has it. */
	onAsk: ((url: string) => Promise<void> | void) | null = null;
	/** Runs with the body of each commit the device sends, before the server has it. */
	onCommit: ((body: string) => Promise<void>) | null = null;
	/** Runs once the server has a commit, before the device hears so. */
	onCommitted: ((body: string) => Promise<void>) | null = null;
	/** Runs with the address of each request once the server has answered it, before the device hears so. */
	onAnswer: ((url: string) => Promise<void> | void) | null = null;
	readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const hash = (init?.method ?? 'GET') === 'GET' ? /\/chunks\/([^?]+)/.exec(String(input))?.[1] : undefined;
		await this.onAsk?.(String(input));
		if (String(input).includes('/commit')) await this.onCommit?.(String(init?.body));
		const answer = await fetch(input, init);
		await this.onAnswer?.(String(input));
		if (String(input).includes('/commit')) await this.onCommitted?.(String(init?.body));
		if (hash) {
			this.asked.push(hash);
			await this.onChunk?.(this.asked.length);
		}
		return answer;
	}) as typeof fetch;

	/** Forgets what was asked so far, and runs `onChunk` for what comes. */
	watch(onChunk: (n: number) => Promise<void> | void): void {
		this.asked.length = 0;
		this.onChunk = onChunk;
	}
}

/** Two people who both have one file, Basia on a network the test can act on. */
export interface Shared {
	world: World;
	arthur: TestDevice;
	basia: TestDevice;
	net: WatchedNet;
	/** Basia's pairing, to start her Obsidian again on the same vault. */
	pairing: { info: DeviceInfo; keys: ReturnType<typeof keysFrom> };
}

/** Two people with one file, `path` holding `content`, on both. `socket`: Basia's connection. */
export async function sharing(path: string, content: Uint8Array | string, socket?: (url: string) => SocketLike): Promise<Shared> {
	const world = new World();
	const net = new WatchedNet();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const keys = keysFrom(await generateKeys());
	const code = await arthur.engine.api.invite('person');
	const info = await claimInvite(fetch, world.server.url, world.vault, { code, deviceName: "Basia's laptop", personName: 'Basia' }, keys);
	const basia = await world.joined('Basia', info, keys, { fetch: net.fetch, ...(socket ? { socket } : {}) });
	await online(basia);
	arthur.fs.put(path, content);
	await world.settle();
	expect(basia.fs.files.has(path)).toBe(true);
	return { world, arthur, basia, net, pairing: { info, keys } };
}

export const bytesAt = (d: TestDevice, path: string) => d.fs.files.get(path)?.bytes;
/** A device's conflict copies. */
export const copies = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.includes('(conflict')).sort();
/** The conflicts the person was told of. */
export const told = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict').map((e) => e.value as { path: string; copy: string });
/** The paths of a device's files that hold `bytes`. */
export const holding = (d: TestDevice, bytes: Uint8Array) => [...d.fs.files].filter(([, f]) => Buffer.from(f.bytes).equals(Buffer.from(bytes))).map(([p]) => p);

/** A canvas as Obsidian writes it, a card a line. */
export const canvas = (cards: Record<string, string>) =>
	`{\n\t"nodes":[\n${Object.entries(cards)
		.map(([id, text]) => `\t\t${JSON.stringify({ id, type: 'text', text, x: 0, y: 0, width: 250, height: 60 })}`)
		.join(',\n')}\n\t],\n\t"edges":[]\n}`;
/** A canvas' cards on a device, id → text. */
export const cardsOf = (d: TestDevice, path: string) =>
	Object.fromEntries((JSON.parse(d.fs.text(path)!) as { nodes: { id: string; text: string }[] }).nodes.map((n) => [n.id, n.text]));

/** A device's connection whose incoming messages wait while it is held, and then come in the order they were sent. */
export function heldLine() {
	let waiting: (() => void)[] | null = null;
	const socket = (url: string): SocketLike => {
		const ws = new WebSocket(url);
		const own = { send: (data: never) => ws.send(data), close: (code?: number, reason?: string) => ws.close(code, reason) } as unknown as SocketLike;
		Object.defineProperty(own, 'readyState', { get: () => ws.readyState });
		Object.defineProperty(own, 'binaryType', { set: (type: 'arraybuffer') => (ws.binaryType = type) });
		ws.onopen = () => own.onopen?.(undefined as never);
		ws.onclose = (e) => own.onclose?.(e as never);
		ws.onerror = (e) => own.onerror?.(e as never);
		ws.onmessage = (e) => {
			const say = () => own.onmessage?.(e as never);
			if (waiting) waiting.push(say);
			else say();
		};
		return own;
	};
	return {
		socket,
		hold: () => void (waiting = []),
		release: () => {
			const all = waiting ?? [];
			waiting = null;
			for (const say of all) say();
		}
	};
}
