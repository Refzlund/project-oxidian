import { fetch as handle, type Env } from './fetch';

/**
 * The plain Worker module the released server is built from (Cloudflare's Deploy button runs `wrangler deploy` on
 * it). devflare uses `fetch.ts` and `do.vault.ts` directly; both paths run the same code.
 */
export { VaultRoom } from './do.vault';

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		return handle({ request, env });
	}
};
