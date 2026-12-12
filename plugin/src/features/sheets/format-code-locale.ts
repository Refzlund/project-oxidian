/*
	──────────────────────────────
	   A format code's own language
	──────────────────────────────
	Excel writes a language into a code as the hex part of a `[$…-XXX]` tag: `[$kr.-406]` is kroner in
	Danish, `[$-414]` Norwegian with no symbol. Here that language decides the code's decimal mark,
	thousands mark and month and day names, whatever language Obsidian runs in, so a code can pin
	`kr. 12 500,00` (`[$kr.-414] #,##0.00`).

	→ KEY: Excel itself takes only month and day names from the tag; its separators always follow the
	  computer. Here the tag sets the separators too: it is the one way to write a format that shows the
	  same in every language, which a shared vault needs.
	→ NOTE: a language not in the list below is ignored (the code shows in Obsidian's language, as
	  before), never an error: files from Excel carry many tags.
*/

/** Excel language ids (LCID, the hex in `[$…-XXX]`) and the language each stands for. */
const languages: Record<number, string> = {
	0x0406: 'da-DK',
	0x0414: 'nb-NO',
	0x0814: 'nn-NO',
	0x041d: 'sv-SE',
	0x081d: 'sv-FI',
	0x040b: 'fi-FI',
	0x040f: 'is-IS',
	0x0409: 'en-US',
	0x0809: 'en-GB',
	0x0c09: 'en-AU',
	0x1009: 'en-CA',
	0x1809: 'en-IE',
	0x0407: 'de-DE',
	0x0807: 'de-CH',
	0x0c07: 'de-AT',
	0x040c: 'fr-FR',
	0x080c: 'fr-BE',
	0x0c0c: 'fr-CA',
	0x100c: 'fr-CH',
	0x0410: 'it-IT',
	0x040a: 'es-ES',
	0x0c0a: 'es-ES',
	0x080a: 'es-MX',
	0x0413: 'nl-NL',
	0x0813: 'nl-BE',
	0x0816: 'pt-PT',
	0x0416: 'pt-BR',
	0x0415: 'pl-PL',
	0x0405: 'cs-CZ',
	0x040e: 'hu-HU',
	0x0419: 'ru-RU',
	0x0422: 'uk-UA',
	0x0408: 'el-GR',
	0x041f: 'tr-TR',
	0x0411: 'ja-JP',
	0x0412: 'ko-KR',
	0x0804: 'zh-CN',
	0x0404: 'zh-TW',
	0x0439: 'hi-IN'
}

/**
 * The language a format code's first `[$…-XXX]` tag names, as a BCP 47 tag; null when it has none or
 * names one not in the list. Quoted text and `\x` are skipped, so `"[$-406]"` written as text names nothing.
 *
 * @example codeLanguage('[$kr.-414] #,##0.00') // 'nb-NO'
 */
export function codeLanguage(code: string): string | null {
	for (let i = 0; i < code.length; i++) {
		const ch = code[i]
		if (ch === '"') {
			const close = code.indexOf('"', i + 1)
			if (close === -1) return null
			i = close
		} else if (ch === '\\') i++
		else if (ch === '[') {
			const close = code.indexOf(']', i + 1)
			if (close === -1) return null
			const tag = /^\$[^-]*-([0-9a-f]+)$/i.exec(code.slice(i + 1, close).trim())
			// The first language tag decides; later ones (another section's) can't contradict it.
			if (tag) return languages[Number.parseInt(tag[1], 16) & 0xffff] ?? null
			i = close
		}
	}
	return null
}
