/**
 * Telling a Danish address search from one abroad. Danish addresses are looked up in the Danish address
 * register unless the search names another country, the way an address is written: as its own last part,
 * after a comma (`Streetname 13, Poland`, `Rue de Rivoli 1, 75001 Paris, France`).
 *
 * Only a whole part counts, so street names that contain a country (`Sverigevej`, `Norgesvej`,
 * `Tysklandsvej`) and towns are never taken for one.
 */
export interface Country {
	/** ISO 3166-1 alpha-2, upper case (`DK`, `PL`). */
	code: string
	name: string
}

/** Languages whose country names are recognised (English, Danish, the neighbours, and the device's own). */
const languages = ['en', 'da', 'de', 'sv', 'nb', 'nl', 'fr', 'es', 'it', 'pl', 'pt']

/**
 * Codes the runtime names but that aren't current countries: groupings (EU, UN, QO…), retired codes that
 * it names like today's country (DD "Germany", VD "Vietnam", CS "Serbia", UK, FX…), and areas that are part
 * of one (IC Canary Islands, EA Ceuta and Melilla…). Searching "in" one of these would find nothing.
 */
const notCountries = new Set(
	'AA AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH NT QO QU RH SU TA TP UK UN VD XA XB XK YD YU ZR ZZ'.split(' ')
)

let byName: Map<string, string> | null = null

const normalise = (text: string) =>
	text
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[.']/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase()

/** Every country name (in the languages above) → its code, built once from the runtime's own country names. */
function countryNames(): Map<string, string> {
	if (byName) return byName
	byName = new Map()
	const deviceLanguage = typeof navigator !== 'undefined' ? navigator.language?.split('-')[0] : undefined
	const names = [...new Set([...languages, ...(deviceLanguage ? [deviceLanguage] : [])])].flatMap((language) => {
		try {
			return [new Intl.DisplayNames([language], { type: 'region', fallback: 'none' })]
		} catch {
			return []
		}
	})
	const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
	for (const first of letters) {
		for (const second of letters) {
			const code = `${first}${second}`
			for (const display of names) {
				const name = display.of(code)
				// Real countries only: not "Europe", "World", "Unknown Region" and the like (codes without a country).
				if (!name || name === code || notCountries.has(code)) continue
				byName.set(normalise(name), code)
			}
		}
	}
	// Short and common names the runtime may not list.
	for (const [name, code] of Object.entries(extraNames)) byName.set(normalise(name), code)
	return byName
}

const extraNames: Record<string, string> = {
	USA: 'US',
	'U.S.A.': 'US',
	'United States of America': 'US',
	UK: 'GB',
	England: 'GB',
	Scotland: 'GB',
	Wales: 'GB',
	'Northern Ireland': 'GB',
	Holland: 'NL',
	Danmark: 'DK',
	Grønland: 'GL',
	Færøerne: 'FO',
	Deutschland: 'DE',
	Polska: 'PL',
	Sverige: 'SE',
	Norge: 'NO',
	Suomi: 'FI',
	Ísland: 'IS',
	España: 'ES',
	Italia: 'IT',
	Česko: 'CZ',
	Österreich: 'AT',
	Schweiz: 'CH'
}

/** The country `name` (any of the languages above), or null. */
export function countryNamed(name: string): Country | null {
	const code = countryNames().get(normalise(name))
	return code ? { code, name: name.trim() } : null
}

/**
 * The country a search names, or null when it names none (then it's taken as Danish): the last part after
 * a comma, when that whole part is a country. Without a comma nothing counts, because words after a house
 * number are as often part of a Danish address (`Strandvejen 3 Holland`, `Hovedgaden 4 Island`).
 */
export function countryOf(query: string): Country | null {
	const parts = query.replace(/[\s,]+$/, '').split(',')
	if (parts.length < 2) return null
	const last = parts[parts.length - 1].trim()
	return last ? countryNamed(last) : null
}

/** Whether a search is for a Danish address: it names no country, or Denmark itself. */
export const isDanishSearch = (query: string) => {
	const country = countryOf(query)
	return !country || country.code === 'DK'
}
