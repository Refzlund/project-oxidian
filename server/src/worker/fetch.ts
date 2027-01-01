import { handle, type Platform } from '../http/router';
import { ServerSetup } from '../http/claim';
import type { RpcMethod, RpcReply } from '../core/rpc';
import type { VaultRoom } from './do.vault';
import { askVault } from './vault-calls';

export interface Env {
	VAULT: DurableObjectNamespace<VaultRoom>;
	CHUNKS: R2Bucket;
	/** Optional: the server makes its own if these aren't set. */
	SESSION_SECRET?: string;
	SETUP_KEY?: string;
	/** "owner/name" of this server's own GitHub repository, written by its update workflow. */
	OXIDIAN_REPO?: string;
}

/** The `oxidian` program, built into a released server (scripts/bundle.ts); neither name exists in one run from source. */
declare const OXIDIAN_PROGRAM: string;
declare const OXIDIAN_PROGRAM_HASH: string | undefined;

/** The server's own state lives in one small R2 object, read once per Worker instance and cached. */
let setupCache: ServerSetup | null = null;
function serverSetup(env: Env): ServerSetup {
	setupCache ??= new ServerSetup({
		async get() {
			const obj = await env.CHUNKS.get('_server/state.json');
			return obj ? { value: await obj.text(), etag: obj.etag } : null;
		},
		async putIf(value, etag) {
			if (etag === null) {
				// First write. Two first requests at the same instant could both get here; ServerSetup reads the
				// state back afterwards, so both then use whichever write landed last.
				if (await env.CHUNKS.head('_server/state.json')) return false;
				await env.CHUNKS.put('_server/state.json', value);
				return true;
			}
			// Claiming: only if nobody changed it since it was read (R2 compares ETags).
			return (await env.CHUNKS.put('_server/state.json', value, { onlyIf: { etagMatches: etag } })) !== null;
		}
	});
	return setupCache;
}

function platform(env: Env): Platform {
	return {
		vault: (id) => {
			const stub = env.VAULT.getByName(id);
			return { call: (method: RpcMethod, args: unknown[]) => askVault(() => stub.call(method, args) as Promise<RpcReply>) };
		},
		blobs: {
			async put(key, bytes) {
				await env.CHUNKS.put(key, bytes);
			},
			async get(key) {
				const obj = await env.CHUNKS.get(key);
				// Chunks are at most 16 MB, so reading one whole is fine, and it works through devflare's test bridge.
				return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
			},
			async body(key) {
				// Piped, never read whole: a chunk bundle carries up to 16 MiB (bundle.ts).
				// → GOTCHA: `obj.body` throws DataCloneError under devflare/test on Bun (Miniflare's proxy can't transfer a
				//   stream there, oven-sh/bun#11145), so worker.test.ts can't reach this; workerd itself streams it.
				const obj = await env.CHUNKS.get(key);
				return obj ? { body: obj.body, size: obj.size } : null;
			}
		},
		vaults: {
			// One small R2 marker per vault: checking it costs far less than waking a Durable Object.
			has: async (id) => (await env.CHUNKS.head(`_vaults/${id}`)) !== null,
			add: async (id) => void (await env.CHUNKS.put(`_vaults/${id}`, '1'))
		},
		setup: serverSetup(env),
		secret: env.SESSION_SECRET || undefined,
		setupKey: env.SETUP_KEY,
		repo: env.OXIDIAN_REPO || undefined,
		// Asked by the hash, so the code itself is written into the bundle once.
		program: async () => (typeof OXIDIAN_PROGRAM_HASH === 'undefined' ? null : { code: OXIDIAN_PROGRAM, hash: OXIDIAN_PROGRAM_HASH }),
		upgrade(request, vaultId, principal) {
			// A fresh URL the Worker builds itself: nothing from the client's URL reaches the vault.
			const url = new URL('https://vault.internal/socket');
			url.searchParams.set('principal', JSON.stringify(principal));
			return askVault(() => env.VAULT.getByName(vaultId).fetch(new Request(url, { headers: { upgrade: 'websocket' } })));
		}
	};
}

export async function fetch(event: { request: Request; env: Env }): Promise<Response> {
	return handle(event.request, platform(event.env));
}
