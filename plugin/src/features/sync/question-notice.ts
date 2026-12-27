import { Notice } from 'obsidian'

/**
 * @description A notice that asks the person something, for as long as that is to be decided: shown once, and again only when there is
 *   more to it. With less of it, it says so where it stands: clicked away, it stays away. It goes as soon as nothing is asked any more:
 *   answered, wherever that was, or settled by itself.
 */
export class StandingQuestion<About> {
	/** (It may have been clicked away: the question is still in the settings then, and nothing that is done with it here shows.) */
	private notice: AskedAbout<About> | null = null

	/**
	 * @param about - what it asks about
	 * @param isNew - whether there is something in it that it wasn't about before
	 * @param show - shows it, until it's hidden
	 */
	ask(about: About, isNew: boolean, show: (about: About) => AskedAbout<About>): void {
		if (this.notice && !isNew) return this.notice.say(about)
		this.over()
		this.notice = show(about)
	}

	/** There is less to ask about: said where it stands. */
	now(about: About): void {
		this.notice?.say(about)
	}

	/** There is no question any more. */
	over(): void {
		this.notice?.hide()
		this.notice = null
	}
}

/** The notice, once it's shown. */
export interface AskedAbout<About> {
	hide(): unknown
	/** Asks about this instead. */
	say(about: About): void
}

/** One answer, as a button. */
export interface Answer<About> {
	/** Obsidian's class for how it looks: `mod-cta` for the one to take, `mod-warning` for one that loses something. */
	cls: string
	words: (about: About) => string
	run: () => void
}

/**
 * @description Asks something, with the answers as buttons. It stays until it's answered or hidden. An answer takes one click, and hides it.
 * @param question - its words
 */
export function askWithButtons<About>(about: About, question: (about: About) => string, answers: readonly Answer<About>[]): AskedAbout<About> {
	const fragment = createFragment()
	const box = fragment.createDiv()
	const text = box.createDiv()
	const buttons = box.createDiv()
	buttons.style.display = 'flex'
	buttons.style.flexWrap = 'wrap'
	buttons.style.gap = '8px'
	buttons.style.marginTop = '6px'
	const notice = new Notice(fragment, 0)
	const shown = answers.map(({ cls, words, run }) => {
		const button = buttons.createEl('button', { cls })
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			notice.hide()
			run()
		})
		return { button, words }
	})
	const say = (now: About) => {
		text.setText(question(now))
		for (const { button, words } of shown) button.setText(words(now))
	}
	say(about)
	return { hide: () => notice.hide(), say }
}
