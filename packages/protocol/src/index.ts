export const PROTOCOL_VERSION = 1;
/** Text sent as a socket ping; the server answers with PONG without waking. */
export const PING = 'ping';
export const PONG = 'pong';

/**
 * The newest server release this code knows. The server reports its own in /api/health; when it's older than the
 * plugin's, the plugin offers "Server update available". Bump it with each server release.
 */
export const SERVER_VERSION = '0.1.29';

/** Whether release `a` is older than `b` (both "major.minor.patch"). */
export function olderVersion(a: string, b: string): boolean {
	const x = a.split('.').map(Number);
	const y = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
	return false;
}

/** The public repository Cloudflare's "Deploy to Cloudflare" button copies the server from. */
export const SERVER_REPO = 'Refzlund/project-oxidian-server';
export const DEPLOY_URL = `https://deploy.workers.cloudflare.com/?url=https://github.com/${SERVER_REPO}`;

export * from './limits';
export * from './errors';
export * from './types';
export * from './encoding';
export * from './schemas';
export * from './answers';
export * from './frames';
export * from './auth';
export * from './relay';
