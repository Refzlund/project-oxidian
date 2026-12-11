import { describe, expect, test } from 'bun:test'
import type { WorkerMessage } from '../worker/protocol'
import { startMainThread } from './main-thread-worker'

/** An idle queue the test runs by hand, so "nothing runs until idle" is observable. */
function idleQueue() {
	const tasks: (() => void)[] = []
	return {
		idle: (task: () => void) => void tasks.push(task),
		runIdle() {
			while (tasks.length) tasks.shift()?.()
		},
		get waiting() {
			return tasks.length
		}
	}
}

/** Lets microtasks (message delivery) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A tiny engine in the worker's own shape: doubles numbers, answers anything else as given. */
const doubler = `
	self.onmessage = ({ data }) => self.postMessage({ type: 'result', id: data.id, ok: true, value: data.args[0] * 2 })
	self.postMessage({ type: 'ready' })
`

describe('startMainThread', () => {
	test('evaluates the code only when idle, then delivers its messages asynchronously', async () => {
		const queue = idleQueue()
		const received: WorkerMessage[] = []
		const thread = startMainThread(doubler, queue.idle)
		thread.onmessage = ({ data }) => void received.push(data)
		expect(queue.waiting).toBe(1)
		expect(received).toEqual([])

		queue.runIdle()
		expect(received).toEqual([])
		await flush()
		expect(received).toEqual([{ type: 'ready' }])

		thread.postMessage({ id: 7, fn: 'double', args: [21] })
		expect(queue.waiting).toBe(1)
		queue.runIdle()
		await flush()
		expect(received.at(-1)).toEqual({ type: 'result', id: 7, ok: true, value: 42 })
	})

	test('clones messages both ways, as a worker would', async () => {
		const queue = idleQueue()
		const seen: unknown[] = []
		const echo = `
			self.onmessage = ({ data }) => { globalThis.__seenByEngine = data.args[0]; self.postMessage({ type: 'result', id: data.id, ok: true, value: data.args[0] }) }
			self.postMessage({ type: 'ready' })
		`
		const thread = startMainThread(echo, queue.idle)
		thread.onmessage = ({ data }) => {
			if (data.type === 'result' && data.ok) seen.push(data.value)
		}
		queue.runIdle()

		const sent = { list: [1, 2] }
		thread.postMessage({ id: 1, fn: 'echo', args: [sent] })
		sent.list.push(3)
		queue.runIdle()
		await flush()
		const seenByEngine = (globalThis as Record<string, unknown>).__seenByEngine
		delete (globalThis as Record<string, unknown>).__seenByEngine
		expect(seenByEngine).toEqual({ list: [1, 2] })
		expect(seen).toEqual([{ list: [1, 2] }])
		expect(seen[0]).not.toBe(seenByEngine)
	})

	test('a value a worker could not send fails in the engine code here too', () => {
		const queue = idleQueue()
		const thrown: unknown[] = []
		const sendsFunction = `
			self.onmessage = ({ data }) => { try { self.postMessage({ type: 'result', id: data.id, ok: true, value: () => 1 }) } catch (e) { globalThis.__thrown = e } }
			self.postMessage({ type: 'ready' })
		`
		const thread = startMainThread(sendsFunction, queue.idle)
		queue.runIdle()
		thread.postMessage({ id: 1, fn: 'f', args: [] })
		queue.runIdle()
		thrown.push((globalThis as Record<string, unknown>).__thrown)
		delete (globalThis as Record<string, unknown>).__thrown
		expect(thrown[0]).toBeInstanceOf(DOMException)
		expect((thrown[0] as DOMException).name).toBe('DataCloneError')
	})

	test('code that throws while starting is reported as an error, like a failing worker script', () => {
		const queue = idleQueue()
		const errors: (string | undefined)[] = []
		const thread = startMainThread('throw new TypeError("no workers here either")', queue.idle)
		thread.onerror = ({ message }) => void errors.push(message)
		queue.runIdle()
		expect(errors).toEqual(['TypeError: no workers here either'])
	})

	test('after terminate, nothing waiting runs and nothing more is delivered', async () => {
		const queue = idleQueue()
		const received: WorkerMessage[] = []
		const thread = startMainThread(doubler, queue.idle)
		thread.onmessage = ({ data }) => void received.push(data)
		queue.runIdle()
		await flush()

		thread.postMessage({ id: 1, fn: 'double', args: [1] })
		thread.terminate()
		queue.runIdle()
		await flush()
		expect(received).toEqual([{ type: 'ready' }])
	})
})
