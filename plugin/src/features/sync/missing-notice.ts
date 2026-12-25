import { Notice } from 'obsidian'
import { missingText, missingWords, type Missing } from './notice-text'

/**
 * @description The notice that asks about files missing on this device. Every pass finds them missing until there is an answer: it's
 *   shown once, and again only when more files are missing. With some of them back it says so where it stands: clicked away, it stays away. It
 *   goes as soon as nothing is asked any more: answered, wherever that was, or with the files back.
 */
export class MissingQuestion {
	/** (It may have been clicked away: the question is still in the settings then, and nothing that is done with it here shows.) */
	private notice: AskedAbout | null = null

	/**
	 * @param missing - what it asks about
	 * @param isNew - whether files are among them that it wasn't about before
	 * @param show - shows it, until it's hidden
	 */
	ask(missing: Missing, isNew: boolean, show: (missing: Missing) => AskedAbout): void {
		if (this.notice && !isNew) return this.notice.say(missing)
		this.over()
		this.notice = show(missing)
	}

	/** There is no question any more. */
	over(): void {
		this.notice?.hide()
		this.notice = null
	}
}

/** The notice, once it's shown. */
export interface AskedAbout {
	hide(): unknown
	/** Asks about these instead. */
	say(missing: Missing): void
}

/** What the person can answer when many files are gone from this device. */
export interface MissingAnswers {
	bringBack: () => void
	deleteForAll: () => void
}

/**
 * @description Asks about many files that are gone from this device, with both answers as buttons. It stays until it's answered or
 *   hidden: dismissed without an answer, the question is still in the settings, and nothing is deleted.
 */
export function askAboutMissing(missing: Missing, answers: MissingAnswers): AskedAbout {
	const fragment = createFragment()
	const box = fragment.createDiv()
	const question = box.createDiv()
	const buttons = box.createDiv()
	buttons.style.display = 'flex'
	buttons.style.flexWrap = 'wrap'
	buttons.style.gap = '8px'
	buttons.style.marginTop = '6px'
	const notice = new Notice(fragment, 0)
	const answer = (cls: string, run: () => void) => {
		const button = buttons.createEl('button', { cls })
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			notice.hide()
			run()
		})
		return button
	}
	const back = answer('mod-cta', answers.bringBack)
	answer('mod-warning', answers.deleteForAll).setText('Delete for everyone')
	const say = (now: Missing) => {
		const words = missingWords(now.files)
		question.setText(`${missingText(now)} Should ${words.they} be deleted for everyone? ${words.until}`)
		back.setText(words.back)
	}
	say(missing)
	return { hide: () => notice.hide(), say }
}
