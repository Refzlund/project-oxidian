import { afterAll, expect, test } from 'bun:test';
import { online, World } from './harness';

const world = new World();
afterAll(() => world.stop());

test('an admin turns automatic server updates off and on; others may not; the health check says which', async () => {
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	const health = async () => (await (await fetch(`${world.server.url}/api/health`)).json()) as { autoUpdate: boolean; version: string };

	expect((await health()).autoUpdate).toBe(true);
	await arthur.engine.api.setServerAutoUpdate(false);
	expect((await health()).autoUpdate).toBe(false);
	const refused = (await basia.engine.api.setServerAutoUpdate(true).catch((e) => e)) as { code: string };
	expect(refused.code).toBe('forbidden');
	expect((await health()).autoUpdate).toBe(false);
	await arthur.engine.api.setServerAutoUpdate(true);
	expect((await health()).autoUpdate).toBe(true);
});

test('the health check names the server’s own repository once it knows it, and only a well-formed one', async () => {
	const { startLocalServer } = await import('../src/local/server');
	for (const [repo, shown] of [['someone/my-sync', 'someone/my-sync'], ['bad repo"/x', undefined], [undefined, undefined]] as const) {
		const server = startLocalServer({ setupKey: 'k', secret: 's', repo });
		try {
			const body = (await (await fetch(`${server.url}/api/health`)).json()) as { repo?: string };
			expect(body.repo).toBe(shown);
		} finally {
			await server.stop();
		}
	}
});
