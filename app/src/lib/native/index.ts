/*
	──────────────────────────────
	      Calling the native side
	──────────────────────────────
	Every screen talks to Kotlin through `call()` and `listen()` here, never through
	`invoke` directly, so the same screens run in a desktop browser against the mock.

	→ KEY: inside Tauri every call is `invoke('companion_call', { method, args })` (see contract.ts).
	→ KEY: outside Tauri (no `window.__TAURI_INTERNALS__`) the in-memory mock in `mock.ts` answers,
	  so `bun run dev` shows the whole app with realistic data.
	→ GOTCHA: plugin listener permissions may be refused on the phone, so `listen()` never throws;
	  the app store also polls (see `state.svelte.ts`) and never relies on events alone.
*/

import type { Command, NativeEvents, NativeMethods } from './contract'

/** True when the app runs inside the Tauri shell on the phone. */
export function isNative(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** The mock, loaded only when needed so the phone build never runs it. */
let mockModule: Promise<typeof import('./mock')> | null = null
const mock = () => (mockModule ??= import('./mock'))

/**
 * @description Calls one method of the Kotlin `CompanionPlugin` (or the mock outside Tauri).
 * @param method - a method named in `NativeMethods`
 * @param args - its arguments, as the contract types them
 * @returns its result
 * @throws whatever the native side rejects with (an `Error` carrying its message)
 */
export async function call<M extends keyof NativeMethods>(method: M, args: NativeMethods[M]['args']): Promise<NativeMethods[M]['result']> {
	if (!isNative()) return (await mock()).mockCall(method, args)
	const { invoke } = await import('@tauri-apps/api/core')
	try {
		return await invoke<NativeMethods[M]['result']>('companion_call', { method, args })
	} catch (error) {
		// PROPAGATE: Tauri rejects with a bare string; give callers a real Error that names the method.
		throw new Error(`${method}: ${typeof error === 'string' ? error : error instanceof Error ? error.message : JSON.stringify(error)}`, { cause: error })
	}
}

/**
 * @description Listens to one native event. Never throws: a refused listener permission is reported
 * once to the console and the returned stop function does nothing (the store polls instead).
 * @param event - an event named in `NativeEvents`
 * @param handler - called with each payload
 * @returns a function that stops listening
 */
export async function listen<E extends keyof NativeEvents>(event: E, handler: (payload: NativeEvents[E]) => void): Promise<() => void> {
	if (!isNative()) return (await mock()).mockListen(event, handler)
	try {
		const { addPluginListener } = await import('@tauri-apps/api/core')
		const listener = await addPluginListener<NativeEvents[E]>('companion', event, handler)
		return () => void listener.unregister()
	} catch (error) {
		// RECOVER: polling covers what this event would have told us; say so once, with the cause.
		console.warn(`[oxidian-companion] listening to "${event}" was refused; polling instead.`, error)
		return () => {}
	}
}

/**
 * @description The sentence a failed `call` carries, for the screen. The native side rejects with words for a
 * person, which arrive as `<method>: [<code>] - <sentence>` (`call` adds the method; Tauri's Android bridge adds
 * the code); both are taken off here.
 * @param error - what `call` threw
 * @example failureText(new Error('join: [invite-used] - This link no longer works.')) → 'This link no longer works.'
 */
export function failureText(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error)
	return text.replace(/^[A-Za-z]+:\s*/, '').replace(/^\[[\w-]+\]\s*-\s*/, '')
}

/** @description Sends (or queues offline) one edit; shorthand for `call('command', { cmd })`. */
export function sendCommand(cmd: Command) {
	return call('command', { cmd })
}
