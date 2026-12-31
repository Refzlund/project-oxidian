/*
	──────────────────────────────
	     Reaching the server
	──────────────────────────────
	Agents' machines often reach the internet through a proxy alone, named in `HTTPS_PROXY`. Measured (2026-12-22): Bun's
	`fetch` uses it, and its `WebSocket` only when handed it; Node's use it, both, only when started with
	`NODE_USE_ENV_PROXY=1`, from 22.21 and 24.5 on, and older ones never do. So under Node the program starts itself again
	with it, once.
*/
import type { Fetch, SocketLike } from '@oxidian/sync-client';
import { parseWorkspaceLink, workspaceAddress, workspaceKey, KEY_VARIABLE } from '@oxidian/protocol';

type Env = Record<string, string | undefined>;

/** Set for the program started again, so that it isn't a second time. */
export const RESTARTED = 'OXIDIAN_RESTARTED';

const proxyIn = (env: Env, https: boolean): string | undefined => (https ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) || undefined;

/**
 * What an environment says of proxies, all of it: which of these counts is for the runtime's own `fetch` to say, and Bun and Node differ
 * (tried with Bun 1.5.0 and Node 22.24: `ALL_PROXY`, one that is empty, and ranges of addresses in `NO_PROXY`).
 * → KEY: an address in it may hold a login. It's for comparing alone: never in a message, a log or an argument.
 */
export const proxiesIn = (env: Env = process.env): (string | null)[] => ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'].flatMap((name) => [env[name] ?? null, env[name.toUpperCase()] ?? null]);

/** Whether `NO_PROXY` says a host is reached directly: `*`, a name (and all below it), or a name with a port. */
export function withoutProxy(host: string, port: string, env: Env): boolean {
	const list = (env.no_proxy || env.NO_PROXY || '').split(/[\s,]+/).filter(Boolean);
	return list.some((entry) => {
		if (entry === '*') return true;
		const [, name, wanted] = /^(.*?)(?::(\d+))?$/.exec(entry.toLowerCase())!;
		if (wanted && wanted !== port) return false;
		const bare = name.replace(/^\*?\./, '');
		return host === bare || host.endsWith(`.${bare}`);
	});
}

/** The proxy a request to `url` goes through, or null: none is set, or `NO_PROXY` names the host. */
export function proxyFor(url: string, env: Env = process.env): string | null {
	const { protocol, hostname, port } = new URL(url);
	const https = protocol === 'https:' || protocol === 'wss:';
	if (withoutProxy(hostname, port || (https ? '443' : '80'), env)) return null;
	return proxyIn(env, https) ?? null;
}

/** Whether this Node can use a proxy from the environment at all. */
export function nodeTakesProxy(version: string): boolean {
	const [major, minor] = version.split('.').map(Number);
	return major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
}

export interface Runtime {
	node: string;
	bun: boolean;
}
export const runtime = (): Runtime => ({ node: process.versions.node, bun: 'bun' in process.versions });

/**
 * @description What a proxy in the environment means for this process.
 * @returns `restart`: it must be started again to use it; `unable`: this Node can't, so the server may be out of reach;
 *   `fine`: there is none, or it's used already
 */
export function proxyPlan(env: Env, at: Runtime): 'fine' | 'restart' | 'unable' {
	if (at.bun || (!proxyIn(env, true) && !proxyIn(env, false))) return 'fine';
	if (!nodeTakesProxy(at.node)) return 'unable';
	return env.NODE_USE_ENV_PROXY === '1' || env[RESTARTED] ? 'fine' : 'restart';
}

/**
 * @description The arguments and environment to start the program again with. A key in a link moves to the environment:
 *   a process's arguments can be read by everyone on the machine, its environment by its user alone.
 */
export function restartWith(args: readonly string[], env: Env): { args: string[]; env: Env } {
	const next: Env = { ...env, NODE_USE_ENV_PROXY: '1', [RESTARTED]: '1' };
	const bare = args.map((arg) => {
		const link = parseWorkspaceLink(arg);
		if (!link?.key) return arg;
		next[KEY_VARIABLE] = workspaceKey(link.key);
		return workspaceAddress(link.server, link.vault);
	});
	return { args: bare, env: next };
}

/** What to say about proxies when the server can't be reached; undefined when there is nothing to say. */
export const proxyHint = (env: Env = process.env, at = runtime()): string | undefined =>
	proxyPlan(env, at) === 'unable' ? `This machine is set to use a proxy, which Node ${at.node} can't: run the program with Node 22.21 or later, 24.5 or later, or with Bun.` : undefined;

/** The reason a connection failed, in the system's words, from under `fetch failed`. */
export function reasonOf(e: unknown): string | undefined {
	for (let at = e; at instanceof Error; at = at.cause) {
		const code = (at as NodeJS.ErrnoException).code;
		if (code && at.cause === undefined) return code;
		if (at.cause === undefined) return at.message === 'fetch failed' ? undefined : at.message;
	}
	return undefined;
}

/** The program's `fetch`, which remembers how the last request went. */
export class Net {
	/** Null: the last request got an answer. Otherwise why it didn't. */
	down: string | null = null;
	/** Requests made since the start. */
	requests = 0;

	readonly fetch: Fetch = async (input, init) => {
		this.requests++;
		try {
			const answer = await fetch(input, init);
			this.down = null;
			return answer;
		} catch (e) {
			this.down = reasonOf(e) ?? 'no answer';
			throw e;
		}
	};

	/** The socket made last. */
	private live: WebSocket | null = null;

	/** Closes the live socket. The engine makes another by itself, for which it must be signed in. */
	hangUp(): void {
		this.live?.close();
	}

	/** A socket to the server. @throws without `WebSocket` (Node 20): the engine then asks over HTTP now and then */
	readonly socket = (url: string): SocketLike => {
		if (typeof WebSocket === 'undefined') throw new Error('this runtime has no WebSocket');
		const proxy = runtime().bun ? proxyFor(url) : null;
		// Bun's own option; Node takes no second object.
		this.live = proxy ? new WebSocket(url, { proxy } as unknown as string[]) : new WebSocket(url);
		return this.live as unknown as SocketLike;
	};
}
