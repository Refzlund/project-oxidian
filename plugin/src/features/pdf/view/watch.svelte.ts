import { untrack } from 'svelte'

/**
 * Runs `run` with what `read` returns, now and each time the `$state` it reads changes: for code outside a
 * component (a view) that follows reactive state (the editor's tool in use).
 * @param run - what it reads isn't followed: only `read`'s state runs it again
 * @returns a function that stops it
 */
export function watch<T>(read: () => T, run: (value: T) => void): () => void {
	return $effect.root(() => {
		$effect(() => {
			const value = read()
			untrack(() => run(value))
		})
	})
}
