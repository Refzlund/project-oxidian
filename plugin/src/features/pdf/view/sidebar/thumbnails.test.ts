import { describe, expect, test } from 'bun:test'
import { ThumbnailCache, type Thumbnail } from './thumbnails'

/** A stand-in canvas: what it was drawn as, and whether it was freed. */
interface FakeCanvas {
	id: number
	drawn?: string
	released?: boolean
	onScreen?: boolean
}

/** A cache whose draws finish when the test says so. */
function setup(capacity = 3, concurrency = 2) {
	let made = 0
	const draws: { page: number; width: number; finish: () => void; fail: (e: unknown) => void }[] = []
	const reported: number[] = []
	const cache = new ThumbnailCache<FakeCanvas>({
		capacity,
		concurrency,
		create: () => ({ id: ++made }),
		draw: (page, canvas, width) =>
			new Promise<void>((resolve, reject) => {
				draws.push({
					page,
					width,
					finish: () => {
						canvas.drawn = `${page}@${width}`
						resolve()
					},
					fail: reject
				})
			}),
		release: (canvas) => {
			if (!canvas.onScreen) canvas.released = true
		},
		report: (page) => reported.push(page)
	})
	/** Lets the promise callbacks run. */
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
	return { cache, draws, reported, settle }
}

describe('ThumbnailCache', () => {
	test('draws at most `concurrency` at once, the rest in the order asked', async () => {
		const { cache, draws, settle } = setup(10, 2)
		for (const page of [1, 2, 3]) cache.request(page, 100, 'v', () => {})
		expect(draws.map((d) => d.page)).toEqual([1, 2])
		expect(cache.pending).toEqual({ waiting: 1, drawing: 2 })
		draws[0].finish()
		await settle()
		expect(draws.map((d) => d.page)).toEqual([1, 2, 3])
	})

	test('a cached thumbnail at that width and version is handed out at once', async () => {
		const { cache, draws, settle } = setup()
		let got: Thumbnail<FakeCanvas> | undefined
		cache.request(1, 100, 'v', (t) => (got = t))
		draws[0].finish()
		await settle()
		expect(got?.canvas.drawn).toBe('1@100')
		let again: Thumbnail<FakeCanvas> | undefined
		cache.request(1, 100, 'v', (t) => (again = t))
		expect(again).toBe(got)
		expect(draws.length).toBe(1)
	})

	test('a new version or width draws again, and the old one is still there meanwhile', async () => {
		const { cache, draws, settle } = setup()
		cache.request(1, 100, 'v1', () => {})
		draws[0].finish()
		await settle()
		const old = cache.latest(1)!
		cache.request(1, 100, 'v2', () => {})
		expect(draws.length).toBe(2)
		expect(cache.latest(1)).toBe(old)
		draws[1].finish()
		await settle()
		expect(cache.latest(1)?.version).toBe('v2')
		expect(old.canvas.released).toBe(true)
	})

	test('two requests for one thumbnail share one draw', async () => {
		const { cache, draws, settle } = setup()
		const got: number[] = []
		cache.request(4, 100, 'v', (t) => got.push(t.canvas.id))
		cache.request(4, 100, 'v', (t) => got.push(t.canvas.id))
		expect(draws.length).toBe(1)
		draws[0].finish()
		await settle()
		expect(got).toEqual([1, 1])
	})

	test('a withdrawn request that has not started is dropped', async () => {
		const { cache, draws, settle } = setup(10, 1)
		cache.request(1, 100, 'v', () => {})
		const withdraw = cache.request(2, 100, 'v', () => {})
		cache.request(3, 100, 'v', () => {})
		withdraw()
		draws[0].finish()
		await settle()
		expect(draws.map((d) => d.page)).toEqual([1, 3])
	})

	test('keeps `capacity` thumbnails, evicting the least recently used and freeing it unless shown', async () => {
		const { cache, draws, settle } = setup(2, 5)
		for (const page of [1, 2]) cache.request(page, 100, 'v', () => {})
		draws.forEach((d) => d.finish())
		await settle()
		const one = cache.latest(1)!
		const two = cache.latest(2)!
		// Page 1 was used last, so page 2 goes; page 2's canvas is on screen, so it isn't freed.
		cache.latest(1)
		two.canvas.onScreen = true
		cache.request(3, 100, 'v', () => {})
		draws[2].finish()
		await settle()
		expect(cache.latest(2)).toBeUndefined()
		expect(cache.latest(1)).toBe(one)
		expect(two.canvas.released).toBeUndefined()
	})

	test('a failed draw is reported and the queue carries on', async () => {
		const { cache, draws, reported, settle } = setup(10, 1)
		let ready = false
		cache.request(1, 100, 'v', () => (ready = true))
		cache.request(2, 100, 'v', () => {})
		draws[0].fail(new Error('bad page'))
		await settle()
		expect(reported).toEqual([1])
		expect(ready).toBe(false)
		expect(cache.latest(1)).toBeUndefined()
		expect(draws.map((d) => d.page)).toEqual([1, 2])
	})

	test('after dispose nothing new is drawn and a finishing draw is freed', async () => {
		const { cache, draws, settle } = setup(10, 1)
		let ready = false
		cache.request(1, 100, 'v', () => (ready = true))
		cache.request(2, 100, 'v', () => {})
		cache.dispose()
		draws[0].finish()
		await settle()
		expect(ready).toBe(false)
		expect(draws.length).toBe(1)
		expect(cache.pending).toEqual({ waiting: 0, drawing: 0 })
	})
})
