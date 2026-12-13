import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type * as Scan from './scan-state.svelte'

/** Camera answers the test hands out by hand, and the streams stopped. */
const answers: ((stream: MediaStream) => void)[] = []
const stopped: MediaStream[] = []
mock.module('./scan-capture', () => ({
	startCamera: () => new Promise<MediaStream>((resolve) => answers.push(resolve)),
	stopCamera: (stream: MediaStream | null) => void (stream && stopped.push(stream)),
	decodePhoto: async () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
	grabFrame: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
	encodePage: async () => ({}),
	thumbnailOf: () => ({})
}))

let runes: CompiledRunes
let scan: typeof Scan

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['scan-state'])
	scan = await runes.load<typeof Scan>('scan-state')
})
afterAll(() => runes.remove())

/** A stand-in stream, told apart by its name. */
const stream = (name: string) => ({ name }) as unknown as MediaStream

describe('the camera', () => {
	test('a camera that says yes after the screen closed is turned off at once', async () => {
		const state = new scan.ScanState()
		const starting = state.startCamera()
		state.close()
		answers.shift()!(stream('late'))
		await starting
		expect(state.camera).toBeNull()
		expect(stopped).toContainEqual(stream('late'))
	})

	test('a second answer while one camera is on is turned off; the first stays', async () => {
		const state = new scan.ScanState()
		const first = state.startCamera()
		const second = state.startCamera()
		answers.shift()!(stream('one'))
		answers.shift()!(stream('two'))
		await Promise.all([first, second])
		expect(state.camera).toEqual(stream('one'))
		expect(stopped).toContainEqual(stream('two'))
		state.close()
		expect(stopped).toContainEqual(stream('one'))
	})
})
