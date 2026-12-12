import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserPlatform } from '../src/features/math/engines/browser-platform'
import { MathHost, type HostPlatform } from '../src/features/math/engines/host'
import { jobFiles, mathWorker, mathWorkerId } from './math-worker'

/*
	The real thing end to end: the Vite plugin's `virtual:math-worker` module, its exported string
	started by the real host in a real (Bun) Blob-URL worker, and on the main-thread fallback.
*/

let source = ''
const hosts: MathHost[] = []
const limits = { timeLimitMs: 30_000, idleMs: 60_000 }

beforeAll(async () => {
	const plugin = mathWorker()
	const resolveId = plugin.resolveId as (id: string) => string | null
	const load = plugin.load as (this: { addWatchFile(file: string): void }, id: string) => Promise<string>
	const id = resolveId(mathWorkerId) as string
	const code = await load.call({ addWatchFile() {} }, id)

	// Import the module exactly as Vite would bundle it, to read its default export.
	const file = join(tmpdir(), `oxidian-math-worker-${process.pid}.mjs`)
	await Bun.write(file, code)
	source = (await import(pathToFileURL(file).href)).default
	await Bun.file(file).delete()
}, 120_000)

afterAll(() => {
	for (const host of hosts) host.dispose()
})

/** A host on the real platform; `workers: false` takes the platform's Worker away. */
function realHost({ workers = true } = {}) {
	const platform: HostPlatform = browserPlatform(0)
	const host = new MathHost(source, workers ? platform : { ...platform, startWorker: () => null }, limits)
	hosts.push(host)
	return host
}

describe('virtual:math-worker', () => {
	test('exports the worker code as one string', () => {
		expect(typeof source).toBe('string')
		expect(source.length).toBeGreaterThan(500_000)
	})

	test('collects every job file', () => {
		expect(jobFiles()).toEqual(['calculus.ts', 'integers.ts', 'mathjs.ts', 'nerdamer-solve.ts', 'nerdamer.ts'])
	})

	test('answers the smoke jobs in a Blob-URL worker', async () => {
		const host = realHost()
		expect(await host.run('mathjs.evaluate', ['det([[1, 2], [3, 4]])'])).toBe('-2')
		expect(await host.run('nerdamer.evaluate', ['factor(x^2-5*x+6)'])).toBe('(-3+x)*(-2+x)')
		expect(host.lastStart?.mode).toBe('worker')
	}, 60_000)

	test('answers the same on the main-thread fallback', async () => {
		const host = realHost({ workers: false })
		expect(await host.run('mathjs.evaluate', ['det([[1, 2], [3, 4]])'])).toBe('-2')
		expect(await host.run('nerdamer.evaluate', ['integrate(x*sin(x), x)'])).toBe('sin(x)-x*cos(x)')
		expect(host.lastStart?.mode).toBe('main-thread')
	}, 60_000)

	test('bigints cross to the engine and back, in a worker and on the main thread alike', async () => {
		for (const host of [realHost(), realHost({ workers: false })]) {
			expect(await host.run('integers.isPrime', [2n ** 607n - 1n])).toBe(true)
			expect(await host.run('integers.factorize', [2n ** 64n + 1n])).toEqual([
				[274177n, 1],
				[67280421310721n, 1]
			])
		}
	}, 60_000)

	test('arguments that cannot be cloned fail at once, in a worker and on the main thread alike', async () => {
		for (const host of [realHost(), realHost({ workers: false })]) {
			expect(await host.run('mathjs.evaluate', ['1+1'])).toBe('2')
			const started = performance.now()
			await expect(host.run('mathjs.evaluate', [() => 1])).rejects.toMatchObject({ reason: 'failed' })
			expect(await host.run('mathjs.evaluate', ['2+2'])).toBe('4')
			expect(performance.now() - started).toBeLessThan(5_000)
		}
	}, 60_000)

	test("a job's error comes back as a failed job, not a crashed engine", async () => {
		const host = realHost()
		await expect(host.run('mathjs.evaluate', ['1 +'])).rejects.toMatchObject({ reason: 'failed' })
		expect(await host.run('mathjs.evaluate', ['1 + 1'])).toBe('2')
	}, 60_000)
})
