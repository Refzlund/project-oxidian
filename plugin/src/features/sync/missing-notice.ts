import { missingText, missingWords, type Missing } from './notice-text'
import { askWithButtons, type AskedAbout } from './question-notice'

/** What the person can answer when many files are gone from this device. */
export interface MissingAnswers {
	bringBack: () => void
	deleteForAll: () => void
}

/**
 * @description Asks about many files that are gone from this device, with both answers as buttons. Dismissed without an answer, the
 *   question is still in the settings, and nothing is deleted.
 */
export function askAboutMissing(missing: Missing, answers: MissingAnswers): AskedAbout<Missing> {
	const question = (now: Missing) => {
		const words = missingWords(now.files)
		return `${missingText(now)} Should ${words.they} be deleted for everyone? ${words.until}`
	}
	return askWithButtons(missing, question, [
		{ cls: 'mod-cta', words: (now) => missingWords(now.files).back, run: answers.bringBack },
		{ cls: 'mod-warning', words: () => 'Delete for everyone', run: answers.deleteForAll }
	])
}
