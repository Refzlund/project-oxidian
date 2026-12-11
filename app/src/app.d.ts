// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		/** Shallow history entries: an open sheet, so the phone's back gesture closes it. */
		interface PageState {
			sheet?: boolean
		}
	}
}

export {}
