import { requestUrl, type RequestUrlResponse } from 'obsidian'
import { countryOf } from './countries'
import type { Place } from './geo'
import {
	googleError,
	inTown,
	parseAdressevaelger,
	parseDanishUnit,
	parseDarLookup,
	parseDarUnits,
	parseGoogleDetails,
	parseGoogleSuggestions,
	parseNominatim,
	townFilter,
	type PlaceSource,
	type PlaceSuggestion
} from './places'

export type { PlaceSuggestion }

/** Google bills a session's searches together only for a few minutes. */
const sessionMaxAgeMs = 3 * 60 * 1000

/** Credit shown under the suggestions, as each service's terms require. */
export const searchCredits: Record<PlaceSource, string> = {
	dar: 'Danish addresses: Danmarks Adresseregister',
	google: 'Powered by Google',
	openstreetmap: 'Search by Nominatim · © OpenStreetMap contributors'
}

/**
 * Klimadatastyrelsen's Adressevælger, the replacement for DAWA's autocomplete. Until it gets user accounts
 * it asks every client to send this shared token.
 */
const adressevaelger = 'https://adressevaelger.dk'
const adressevaelgerToken = 'adressevaelger123'
/** How many the register is asked for when a town is filtered afterwards: every `Odensevej 18` in Denmark is 51. */
const TOWN_SEARCH_MAX = 100

export interface PlaceSearchOptions {
	/** A Google Maps Platform API key, or null. */
	apiKey: () => string | null
	/** Whether to search the Danish address register too. */
	danish: () => boolean
}

/**
 * Searches for places, from up to three services:
 * - **Danish address register** (Adressevælgeren), as you type: Danish addresses with floor and door,
 *   unless the search names another country.
 * - **Google** Places API (New), as you type, when an API key is set.
 * - **OpenStreetMap** (Nominatim) without a key. Its usage policy forbids searching as you type, so only on
 *   request (Enter, or the search button), at most once a second, with results kept so the same search
 *   isn't sent twice.
 */
export class PlaceSearch {
	/** Groups searches and the details of the place picked, which Google bills as one session. */
	#session: { token: string; started: number } | null = null
	#lastNominatim = 0
	#nominatimCache = new Map<string, PlaceSuggestion[]>()
	#flatsCache = new Map<string, unknown>()

	constructor(private readonly options: PlaceSearchOptions) {}

	get hasGoogle() {
		return !!this.options.apiKey()
	}

	/** Whether anything is searched while typing (else only on request). */
	get searchesAsYouType() {
		return this.hasGoogle || this.options.danish()
	}

	/** Whether a search on request (Enter) finds more than searching as you type does. */
	get searchesOnRequest() {
		return !this.hasGoogle
	}

	/**
	 * Suggestions for `query`. `requested`: the user asked for this search (Enter), so OpenStreetMap is
	 * searched too when there's no Google key. A service that fails is skipped; if all fail, this throws.
	 *
	 * With Danish addresses turned on, they come from the register, listed first, unless the search names
	 * another country (`Streetname 13, Poland`; see countries.ts). Then the register is left out, and Google
	 * and OpenStreetMap only look in that country. Places the register doesn't have (a shop, a town, an
	 * address abroad written without its country) still come from Google or OpenStreetMap, after it.
	 * Turned off, nothing is narrowed: Google and OpenStreetMap read the country themselves, and a state
	 * or island named like a country (`Atlanta, Georgia`, `St Helier, Jersey`) isn't taken for one.
	 */
	async search(query: string, requested: boolean): Promise<PlaceSuggestion[]> {
		const text = query.trim()
		if (text.length < 3) return []
		const key = this.options.apiKey()
		const danishOn = this.options.danish()
		const country = danishOn ? countryOf(text) : null
		const abroad = country && country.code !== 'DK' ? country.code : null
		const danish = danishOn && !abroad
		const searches: Promise<PlaceSuggestion[]>[] = []
		if (danish) searches.push(this.#adressevaelger(text))
		if (key) searches.push(this.#google(text, key, abroad))
		else if (requested) searches.push(this.#nominatim(text, abroad))
		if (!searches.length) return []
		const results = await Promise.allSettled(searches)
		if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason
		return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
	}


	/** The suggestions closed without a pick: the next search starts a new Google session. */
	endSession() {
		this.#session = null
	}

	/** The place to save for a picked suggestion. */
	async pick(suggestion: PlaceSuggestion): Promise<Place> {
		if (suggestion.dar) return this.#darPlace(suggestion)
		const key = this.options.apiKey()
		if (!suggestion.googlePlaceId || !key) return { address: suggestion.address, coordinates: suggestion.coordinates }
		const session = this.#session?.token
		this.#session = null
		try {
			const params = session ? `?sessionToken=${encodeURIComponent(session)}` : ''
			const response = await requestUrl({
				url: `https://places.googleapis.com/v1/places/${encodeURIComponent(suggestion.googlePlaceId)}${params}`,
				headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'formattedAddress,location' },
				throw: false
			})
			const body = jsonOf(response)
			if (response.status !== 200) throw new Error(googleError(body) ?? `HTTP ${response.status}`)
			return parseGoogleDetails(body, suggestion.address)
		} catch (error) {
			console.warn('[Oxidian] Could not get the place details from Google', error)
			return { address: suggestion.address }
		}
	}

	async #darPlace(suggestion: PlaceSuggestion): Promise<Place> {
		const { kind, id } = suggestion.dar!
		const path = kind === 'adresse' ? 'adresser' : 'husnumre'
		try {
			const response = await requestUrl({
				url: `${adressevaelger}/${path}/${encodeURIComponent(id)}?token=${adressevaelgerToken}`,
				throw: false
			})
			if (response.status !== 200) throw new Error(`HTTP ${response.status}`)
			return parseDarLookup(jsonOf(response), suggestion.address)
		} catch (error) {
			console.warn('[Oxidian] Could not look up the Danish address', error)
			return { address: suggestion.address }
		}
	}

	/**
	 * Both of the register's searches: house numbers (`Østergade 11G, 5492 Vissenbjerg`, the building) and
	 * addresses (each floor and door: `Østergade 11G, kl. 1, …`), the building first.
	 */
	async #adressevaelger(typed: string): Promise<PlaceSuggestion[]> {
		// "…, Denmark" written last isn't part of the address.
		const text = countryOf(typed)?.code === 'DK' ? typed.replace(/,[^,]*$/, '') : typed
		// A town written by NAME is ignored by the register, which narrows only by postcode: ask without it,
		// for many more, and keep those in that town (see `townFilter`).
		const town = townFilter(text)
		const asked = town?.search ?? text
		const query = `token=${adressevaelgerToken}&maksimum=${town ? TOWN_SEARCH_MAX : 6}&tekst=${encodeURIComponent(asked.slice(0, 73))}`
		let [houses, addresses] = await Promise.all(
			['husnumre', 'adresser'].map(async (kind) => {
				const response = await requestUrl({ url: `${adressevaelger}/${kind}/soeg?${query}`, throw: false })
				if (response.status !== 200) throw new Error(`Danish address register: HTTP ${response.status}`)
				return parseAdressevaelger(jsonOf(response))
			})
		)
		if (town) {
			const housesThere = houses.filter((s) => inTown(s, town.town))
			const addressesThere = addresses.filter((s) => inTown(s, town.town))
			// No match in that town (a typo, or a town the register names differently): the nearest six, as before.
			const found = housesThere.length + addressesThere.length > 0
			houses = (found ? housesThere : houses).slice(0, 6)
			addresses = (found ? addressesThere : addresses).slice(0, 6)
		}
		// A floor and door without a postcode: the register only finds the house numbers (one per town), so
		// their flats on that floor (and door) are looked up and listed first.
		const unit = parseDanishUnit(text)
		let flats: PlaceSuggestion[] = []
		// (Not when the register already found such a flat, i.e. a postcode was given; those are listed first.)
		const isTypedFlat = (s: PlaceSuggestion) =>
			!!unit && s.dar?.kind === 'adresse' && unitOf(s.address)?.floor === unit.floor && (!unit.door || unitOf(s.address)?.door === unit.door)
		flats = addresses.filter(isTypedFlat)
		if (unit && !flats.length) {
			const ids = [...new Set([...houses, ...addresses].filter((s) => s.dar?.kind === 'husnummer').map((s) => s.dar!.id))]
			const lists = await Promise.all(ids.slice(0, 4).map(async (id) => parseDarUnits(await this.#flatsOf(id), unit)))
			flats = lists.flat()
		}
		const seen = new Set<string>()
		return [...flats, ...houses.filter((s) => s.dar), ...addresses].filter((s) => {
			if (seen.has(s.address)) return false
			seen.add(s.address)
			return true
		})
	}

	/**
	 * The register's list of a house number's flats, kept for later searches (typing `st`, `st.`, `st. 8`
	 * asks for the same buildings; a big building's list is hundreds of kilobytes).
	 */
	async #flatsOf(houseId: string): Promise<unknown> {
		const cached = this.#flatsCache.get(houseId)
		if (cached !== undefined) return cached
		const response = await requestUrl({
			url: `${adressevaelger}/husnumre/${encodeURIComponent(houseId)}/adresser?token=${adressevaelgerToken}`,
			throw: false
		})
		if (response.status !== 200) return null
		const body = jsonOf(response)
		if (this.#flatsCache.size >= 20) this.#flatsCache.delete(this.#flatsCache.keys().next().value!)
		this.#flatsCache.set(houseId, body)
		return body
	}

	async #google(input: string, key: string, country: string | null): Promise<PlaceSuggestion[]> {
		if (!this.#session || Date.now() - this.#session.started > sessionMaxAgeMs) {
			this.#session = { token: crypto.randomUUID(), started: Date.now() }
		}
		const response = await requestUrl({
			url: 'https://places.googleapis.com/v1/places:autocomplete',
			method: 'POST',
			contentType: 'application/json',
			headers: { 'X-Goog-Api-Key': key },
			body: JSON.stringify({
				input,
				sessionToken: this.#session.token,
				languageCode: navigator.language || undefined,
				...(country ? { includedRegionCodes: [country.toLowerCase()] } : {})
			}),
			throw: false
		})
		const body = jsonOf(response)
		if (response.status !== 200) throw new Error(`Google: ${googleError(body) ?? `HTTP ${response.status}`}`)
		return parseGoogleSuggestions(body)
	}

	async #nominatim(query: string, country: string | null): Promise<PlaceSuggestion[]> {
		const cacheKey = `${country ?? ''}|${query.toLowerCase()}`
		const cached = this.#nominatimCache.get(cacheKey)
		if (cached) return cached
		// Nominatim's usage policy: no more than one request a second.
		const wait = this.#lastNominatim + 1000 - Date.now()
		if (wait > 0) await sleep(wait)
		this.#lastNominatim = Date.now()
		const response = await requestUrl({
			url: `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6${country ? `&countrycodes=${country.toLowerCase()}` : ''}&q=${encodeURIComponent(query)}`,
			headers: { 'Accept-Language': navigator.language || 'en' },
			throw: false
		})
		if (response.status !== 200) throw new Error(`OpenStreetMap: HTTP ${response.status}`)
		const found = parseNominatim(jsonOf(response))
		if (this.#nominatimCache.size >= 100) this.#nominatimCache.delete(this.#nominatimCache.keys().next().value!)
		this.#nominatimCache.set(cacheKey, found)
		return found
	}
}

/** The floor and door of a register address (`Østergade 11G, st. 8, 5492 Vissenbjerg, Denmark`), if any. */
const unitOf = (address: string) => {
	const part = address.split(', ')[1]
	const m = part && /^(kl|st|k\d|\d{1,2})\.(?:\s+(\S+))?$/i.exec(part)
	return m ? { floor: m[1].toLowerCase(), door: m[2]?.toLowerCase() } : null
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

/** The response's JSON, or null when it isn't JSON (`response.json` throws then). */
function jsonOf(response: RequestUrlResponse): unknown {
	try {
		return response.json
	} catch {
		return null
	}
}
