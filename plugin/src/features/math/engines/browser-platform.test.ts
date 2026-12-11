import { describe, expect, test } from 'bun:test'
import { browserPlatform, type PlatformGlobals } from './browser-platform'

/** Stand-ins for `Worker` and `URL` that record what is created, revoked and terminated. */
function fakeGlobals({ refuse = false } = {}) {
	const created: string[] = []
	const revoked: string[] = []
	const workers: FakeWorker[] = []

	class FakeWorker {
		onmessage: ((event: { data: unknown }) => void) | null = null
		onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null
		onmessageerror: (() => void) | null = null
		terminated = false
		constructor(readonly url: string) {
			if (refuse) throw new DOMException('Refused', 'SecurityError')
			workers.push(this)
		}
		postMessage() {}
		terminate() {
			this.terminated = true
		}
	}

	const globals = {
		Worker: FakeWorker,
		Blob,
		URL: {
			createObjectURL: () => {
				const url = `blob:${created.length}`
				created.push(url)
				return url
			},
			revokeObjectURL: (url: string) => void revoked.push(url)
		}
	} as unknown as PlatformGlobals
	return { globals, created, revoked, workers }
}

describe('browserPlatform workers', () => {
	test("revokes a worker's Blob URL once it has loaded (its first message), and only once", () => {
		const { globals, created, revoked, workers } = fakeGlobals()
		const thread = browserPlatform(0, globals).startWorker('source')
		expect(created).toEqual(['blob:0'])
		expect(revoked).toEqual([])

		workers[0].onmessage?.({ data: { type: 'ready' } })
		expect(revoked).toEqual(['blob:0'])
		thread?.terminate()
		expect(workers[0].terminated).toBe(true)
		expect(revoked).toEqual(['blob:0'])
	})

	test('revokes it when the worker is terminated or fails before loading', () => {
		const { globals, revoked, workers } = fakeGlobals()
		const platform = browserPlatform(0, globals)
		platform.startWorker('source')?.terminate()
		platform.startWorker('source')
		workers[1].onerror?.({ message: 'CSP', preventDefault() {} })
		expect(revoked).toEqual(['blob:0', 'blob:1'])
	})

	test('a refusing constructor throws to the host, and its URL is revoked', () => {
		const { globals, revoked } = fakeGlobals({ refuse: true })
		expect(() => browserPlatform(0, globals).startWorker('source')).toThrow('Refused')
		expect(revoked).toEqual(['blob:0'])
	})

	test('answers null where there are no workers', () => {
		expect(browserPlatform(0, {}).startWorker('source')).toBeNull()
	})
})
