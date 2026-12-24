/** Shows a text; what it gives back takes it away. `stays`: until then, or until the reader closes it. */
export type Show = (text: string, stays: boolean) => { hide(): void }

/**
 * What is said of rows while they're made Private, one thing at a time of each. A text that stays is true until the next try only, so
 * that one takes it away, also when the view was closed in between.
 */
export class Sayings {
	readonly #said = new Map<string, { hide(): void }>()

	constructor(private readonly show: Show) {}

	/**
	 * Says what is being done to a row, for as long as it takes, in place of what was said of it before.
	 * @returns says what came of it instead. Without `stays` it went well: nothing said of what is in that folder stands any more
	 */
	about(path: string, text: string): (result: string, stays: boolean) => void {
		const key = path.toLowerCase()
		const say = (what: string, stays: boolean) => {
			this.#said.get(key)?.hide()
			this.#said.set(key, this.show(what, stays))
		}
		say(text, true)
		return (result, stays) => {
			say(result, stays)
			if (stays) return
			this.#said.delete(key)
			for (const [at, said] of this.#said) {
				if (!at.startsWith(`${key}/`)) continue
				said.hide()
				this.#said.delete(at)
			}
		}
	}
}
