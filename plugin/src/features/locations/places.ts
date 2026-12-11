import { displayAddress, utm32ToLatLng, type Coordinates, type Place } from './geo'

/** Where a suggestion comes from (each is credited under the suggestions). */
export type PlaceSource = 'dar' | 'google' | 'openstreetmap'

/** A search result: shown in the suggestion list, and turned into a place when picked. */
export interface PlaceSuggestion {
	source: PlaceSource
	/** The first line, e.g. the place's name or street. */
	title: string
	/** The rest of the address, if any. */
	detail?: string
	/** The text saved when picked (before any details arrive). */
	address: string
	coordinates?: Coordinates
	/** Google's place ID; its address and coordinates are fetched when picked. */
	googlePlaceId?: string
	/** A Danish address or house number; its coordinates are fetched when picked. */
	dar?: { kind: 'adresse' | 'husnummer'; id: string }
	/**
	 * Not a whole address yet (a Danish street, or a street in one postcode): picking it puts this text in
	 * the field to go on typing, with the cursor at `cursor`.
	 */
	refine?: { text: string; cursor: number }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const textOf = (v: unknown) => (isRecord(v) && typeof v.text === 'string' ? v.text : undefined)

/** Google's error message in a failed response's body, if any. */
export function googleError(body: unknown): string | undefined {
	const error = isRecord(body) ? body.error : undefined
	return isRecord(error) && typeof error.message === 'string' ? error.message : undefined
}

/** Google's Autocomplete (New) response → suggestions (query predictions are left out). */
export function parseGoogleSuggestions(body: unknown): PlaceSuggestion[] {
	const suggestions = isRecord(body) && Array.isArray(body.suggestions) ? body.suggestions : []
	const result: PlaceSuggestion[] = []
	for (const suggestion of suggestions) {
		const prediction = isRecord(suggestion) ? suggestion.placePrediction : undefined
		if (!isRecord(prediction) || typeof prediction.placeId !== 'string') continue
		const full = textOf(prediction.text)
		const format = isRecord(prediction.structuredFormat) ? prediction.structuredFormat : {}
		const title = textOf(format.mainText) ?? full
		if (!title) continue
		result.push({
			source: 'google',
			title,
			detail: textOf(format.secondaryText),
			address: full ?? title,
			googlePlaceId: prediction.placeId
		})
	}
	return result
}

/** Google's Place Details (New) response with `formattedAddress,location`. */
export function parseGoogleDetails(body: unknown, fallbackAddress: string): Place {
	const record = isRecord(body) ? body : {}
	const address =
		typeof record.formattedAddress === 'string' && record.formattedAddress.trim() ? record.formattedAddress : fallbackAddress
	const location = isRecord(record.location) ? record.location : {}
	const lat = location.latitude
	const lng = location.longitude
	return typeof lat === 'number' && typeof lng === 'number' ? { address, coordinates: { lat, lng } } : { address }
}

const stringOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * A Nominatim result's address in a short form from its parts (`addressdetails=1`): name, street and
 * number, postcode and town, country. Falls back to shortening `display_name`.
 */
export function nominatimAddress(item: Record<string, unknown>): string {
	const display = stringOf(item.display_name) ?? ''
	const parts = isRecord(item.address) ? item.address : null
	if (!parts) return displayAddress(display)
	const road = stringOf(parts.road) ?? stringOf(parts.pedestrian) ?? stringOf(parts.footway) ?? stringOf(parts.square)
	const number = stringOf(parts.house_number)
	const street = road ? (number ? `${road} ${number}` : road) : undefined
	const town =
		stringOf(parts.city) ??
		stringOf(parts.town) ??
		stringOf(parts.village) ??
		stringOf(parts.hamlet) ??
		stringOf(parts.suburb) ??
		stringOf(parts.municipality)
	const postcode = stringOf(parts.postcode)
	const country = stringOf(parts.country)
	const name = stringOf(item.name)
	const area = [postcode, town].filter(Boolean).join(' ')
	const pieces = [name && name !== road ? name : undefined, street, area || undefined, country].filter(
		(p): p is string => !!p
	)
	return pieces.length >= 2 ? pieces.join(', ') : displayAddress(display)
}

/** Nominatim's `jsonv2` search response (with `addressdetails=1`) → suggestions. */
export function parseNominatim(body: unknown): PlaceSuggestion[] {
	if (!Array.isArray(body)) return []
	const result: PlaceSuggestion[] = []
	for (const item of body) {
		if (!isRecord(item) || typeof item.display_name !== 'string') continue
		const address = nominatimAddress(item)
		const lat = Number(item.lat)
		const lng = Number(item.lon)
		const [first, ...rest] = address.split(', ')
		result.push({
			source: 'openstreetmap',
			title: first,
			detail: rest.join(', ') || undefined,
			address,
			coordinates: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined
		})
	}
	return result
}

/** Danish addresses are saved with the country, like the others. */
const denmark = 'Denmark'

/**
 * The Danish address register's search (Adressevælgeren, `/adresser/soeg`) → suggestions. Whole addresses
 * (with floor and door) and house numbers can be picked; streets fill in the field to go on typing.
 */
export function parseAdressevaelger(body: unknown): PlaceSuggestion[] {
	const found = isRecord(body) && Array.isArray(body.fund) ? body.fund : []
	const result: PlaceSuggestion[] = []
	for (const hit of found) {
		if (!isRecord(hit)) continue
		const type = stringOf(hit.type)
		const titel = stringOf(hit.titel)
		if (!type || !titel) continue
		// The register writes the fields in either case (`vejnavn` / `vejNavn`).
		const vejnavn = stringOf(hit.vejnavn) ?? stringOf(hit.vejNavn)
		const id = stringOf(hit.id)
		if ((type === 'adresse' || type === 'husnummer') && id) {
			const [street, ...rest] = titel.split(', ')
			result.push({
				source: 'dar',
				title: street,
				detail: rest.join(', ') || undefined,
				address: `${titel}, ${denmark}`,
				dar: { kind: type, id }
			})
		} else if (type === 'navngivenvejpostnummer' && vejnavn) {
			const area = [stringOf(hit.postnr), stringOf(hit.postdistrikt)].filter(Boolean).join(' ')
			const text = `${vejnavn} , ${area}`
			result.push({
				source: 'dar',
				title: vejnavn,
				detail: area || undefined,
				address: text,
				refine: { text, cursor: vejnavn.length + 1 }
			})
		} else if (type === 'vejnavn' && vejnavn) {
			result.push({ source: 'dar', title: vejnavn, address: vejnavn, refine: { text: `${vejnavn} `, cursor: vejnavn.length + 1 } })
		} else if (type === 'vejnavnhusnummer') {
			result.push({ source: 'dar', title: titel, address: titel, refine: { text: `${titel}, `, cursor: titel.length + 2 } })
		}
	}
	return result
}

/** A town typed after a Danish address, split from the part the register is asked for. */
export interface TownFilter {
	/** The search without the town (`Odensevej 18`). */
	search: string
	/** The town as typed (`Glamsbjerg`, or the start of it: `Glams`). */
	town: string
}

/**
 * @description The town typed after the address (`Odensevej 18, Glamsbjerg`), or null when there is none.
 * The register only narrows a search by a POSTCODE; a town's NAME is ignored (measured: `Odensevej 18,
 * Glamsbjerg` returns exactly what `Odensevej 18,` does, the first six of 51, without Glamsbjerg). So the
 * town is split off here and the results are filtered by it instead (`inTown`).
 * → The last part after a comma counts when it has letters and no digits, and isn't a floor or door
 *   written on its own (`st.`, `st. th`, `kl`). A country named there is the caller's to remove first.
 */
export function townFilter(query: string): TownFilter | null {
	const parts = query.replace(/[\s,]+$/, '').split(',')
	if (parts.length < 2) return null
	const town = parts[parts.length - 1].trim()
	const search = parts.slice(0, -1).join(',').trim()
	if (!search || !/[a-zæøå]/i.test(town) || /\d/.test(town)) return null
	if (town.split(/[\s.]+/).filter(Boolean).every((word) => /^(kl|st|tv|th|mf|sal)$/i.test(word))) return null
	return { search, town }
}

/**
 * @description Whether a suggestion lies in the typed town: every typed word starts a word of the part after
 * the street (`Glamsdalen, 5620 Glamsbjerg`), any capitals. The street itself isn't looked at, or
 * `Odensevej 18, Odense` would match every Odensevej.
 */
export function inTown(suggestion: PlaceSuggestion, town: string): boolean {
	const words = (suggestion.detail ?? '').toLowerCase().split(/[\s,.]+/).filter(Boolean)
	const typed = town.toLowerCase().split(/\s+/).filter(Boolean)
	return typed.length > 0 && typed.every((t) => words.some((w) => w.startsWith(t)))
}

/** A Danish floor and door typed in a search (`st. 8`, `1. th`, `kl`, `2 101`). */
export interface DanishUnit {
	/** `st`, `kl`, `k2`, `1`… (lower case, no dot). */
	floor: string
	door?: string
}

/**
 * The floor and door typed after the house number, as Danes write them: `Østergade 11G st. 8`,
 * `Jagtvej 120, 1. 101, 2200`, `Vestergade 3 2. th`, `Nørregade 4 kl`. Null when there's none.
 */
export function parseDanishUnit(query: string): DanishUnit | null {
	// The door may follow the floor's dot directly (`st.tv`, `1.th`), and may end with a dot (`1. th.`).
	// A four-digit number from 1000 up is the postcode, not a door (`Jagtvej 120 st, 2200`).
	const m =
		/\d+\s?[a-zæøå]?[\s,]+(kl|st|k\d|\d{1,2})(?:\.\s*|\s+|(?=[\s,]|$))(?:sal\.?\s*)?(?:,?\s*(?![1-9]\d{3}(?:[\s,]|$))(tv|th|mf|[a-zæøå]?\d{1,4}[a-zæøå]?))?\.?(?=[\s,]|$)/i.exec(
			query
		)
	if (!m) return null
	// `01` is written `1` in the register.
	const floor = m[1].toLowerCase().replace(/^0+(?=\d)/, '')
	return { floor, door: m[2]?.toLowerCase() }
}

/**
 * The flats of a house number (`/husnumre/{id}/adresser`) on the typed floor (and door, if typed) →
 * suggestions. Used when a search with a floor and door but no postcode only finds house numbers.
 */
export function parseDarUnits(body: unknown, unit: DanishUnit): PlaceSuggestion[] {
	const list = isRecord(body) && Array.isArray(body.adresser) ? body.adresser : []
	const result: PlaceSuggestion[] = []
	for (const item of list) {
		if (!isRecord(item)) continue
		const id = stringOf(item.id_lokalid)
		const designation = stringOf(item.adressebetegnelse)
		const floor = stringOf(item.etagebetegnelse)?.toLowerCase()
		const door = stringOf(item.doerbetegnelse)?.toLowerCase()
		if (!id || !designation || floor !== unit.floor) continue
		if (unit.door && door !== unit.door) continue
		const [street, ...rest] = designation.split(', ')
		result.push({
			source: 'dar',
			title: street,
			detail: rest.join(', ') || undefined,
			address: `${designation}, ${denmark}`,
			dar: { kind: 'adresse', id }
		})
	}
	return result
}

/**
 * The register's lookup of an address or house number (`/adresser/{id}`, `/husnumre/{id}`) → the place:
 * its official designation and the coordinates of its entrance.
 */
export function parseDarLookup(body: unknown, fallbackAddress: string): Place {
	const record = isRecord(body) ? body : {}
	const adresse = isRecord(record.adresse) ? record.adresse : null
	const husnummer = isRecord(record.husnummer) ? record.husnummer : isRecord(adresse?.husnummer) ? adresse.husnummer : null
	const designation = stringOf(adresse?.adressebetegnelse) ?? stringOf(husnummer?.adgangsadressebetegnelse)
	const address = designation ? `${designation}, ${denmark}` : fallbackAddress
	const point = isRecord(husnummer?.adgangspunkt) ? husnummer.adgangspunkt : null
	const xy = isRecord(point?.koordinater) ? point.koordinater : null
	const x = Number(xy?.x)
	const y = Number(xy?.y)
	if (!xy || !Number.isFinite(x) || !Number.isFinite(y)) return { address }
	return { address, coordinates: utm32ToLatLng(x, y) }
}
