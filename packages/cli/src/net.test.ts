import { expect, test } from 'bun:test';
import { workspaceKey, workspaceLink } from '@oxidian/protocol';
import { nodeTakesProxy, proxyFor, proxyHint, proxyPlan, reasonOf, restartWith } from './net';

const node = (version: string) => ({ node: version, bun: false });
const PROXY = { HTTPS_PROXY: 'http://proxy:3128' };

test('Node is started again only when a proxy is set, it can use it, and it wasn\'t started again already', () => {
	expect(proxyPlan({}, node('24.6.0'))).toBe('fine');
	expect(proxyPlan(PROXY, node('24.6.0'))).toBe('restart');
	expect(proxyPlan({ https_proxy: 'http://p' }, node('22.21.0'))).toBe('restart');
	expect(proxyPlan({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, node('24.6.0'))).toBe('fine');
	expect(proxyPlan({ ...PROXY, OXIDIAN_RESTARTED: '1' }, node('24.6.0'))).toBe('fine');
	expect(proxyPlan(PROXY, node('20.19.0'))).toBe('unable');
	expect(proxyPlan(PROXY, { node: '24.0.0', bun: true })).toBe('fine');
	expect(['20.19.0', '22.20.9', '22.21.0', '23.9.0', '24.4.1', '24.5.0', '26.0.0'].map(nodeTakesProxy)).toEqual([false, false, true, false, false, true, true]);
	expect(proxyHint(PROXY, node('20.19.0'))).toContain('Node 22.21 or later');
	expect(proxyHint({}, node('20.19.0'))).toBeUndefined();
});

test('started again, the key is in no argument', () => {
	const key = { agentId: 'aB3dE5gH7jK9', secret: 'x'.repeat(43) };
	const link = workspaceLink({ server: 'https://s.example', vault: 'family', key });
	const { args, env } = restartWith(['join', link, 'vault', '--json'], { PATH: '/bin' });
	expect(args).toEqual(['join', 'https://s.example/agent/family', 'vault', '--json']);
	expect(env).toEqual({ PATH: '/bin', NODE_USE_ENV_PROXY: '1', OXIDIAN_RESTARTED: '1', OXIDIAN_KEY: workspaceKey(key) });
	expect(restartWith(['flush'], { OXIDIAN_KEY: 'k' })).toEqual({ args: ['flush'], env: { OXIDIAN_KEY: 'k', NODE_USE_ENV_PROXY: '1', OXIDIAN_RESTARTED: '1' } });
});

test('which requests go through the proxy', () => {
	const env = { ...PROXY, NO_PROXY: 'localhost, .internal,10.0.0.1:8080' };
	expect(proxyFor('wss://s.example/socket', env)).toBe('http://proxy:3128');
	expect(proxyFor('https://a.internal/', env)).toBeNull();
	expect(proxyFor('https://notinternal/', env)).toBe('http://proxy:3128');
	expect(proxyFor('http://s.example/', env)).toBeNull();
	expect(proxyFor('https://10.0.0.1:8080/', env)).toBeNull();
	expect(proxyFor('https://10.0.0.1/', env)).toBe('http://proxy:3128');
	expect(proxyFor('https://s.example/', { ...PROXY, no_proxy: '*' })).toBeNull();
});

test('why a connection failed, from under what fetch says', () => {
	const cause = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' });
	expect(reasonOf(new TypeError('fetch failed', { cause }))).toBe('ECONNREFUSED');
	expect(reasonOf(new TypeError('fetch failed'))).toBeUndefined();
	expect(reasonOf('x')).toBeUndefined();
});
