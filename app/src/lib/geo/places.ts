/*
	──────────────────────────────
	   Places and their coordinates
	──────────────────────────────
	The phone's place search (OpenStreetMap's Nominatim, on Enter) and the `Location Coordinates`
	value Obsidian's maps read.

	→ KEY: `addressFingerprint`, `formatCoordinates`, `parseCoordinates`, `displayAddress` and
	  `nominatimAddress` are FAITHFUL PORTS of the plugin's `features/locations/geo.ts` and
	  `places.ts`; `places.test.ts` checks them against the plugin. A fingerprint that differs makes
	  Obsidian ignore coordinates saved on the phone.
	→ GOTCHA: Nominatim allows one request a second; `searchPlaces` waits its turn.
*/

/** A latitude and longitude, in degrees. */
export interface Coordinates {
	lat: number
	lng: number
}

/** A search result: the address to save, and where it is when known. */
export interface PlaceSuggestion {
	/** The first part of the address (name or street), shown bold. */
	title: string
	/** The rest of the address. */
	detail?: string
	/** The address as saved in `Location`. */
	address: string
	coordinates?: Coordinates
}

/** FNV-1a of the trimmed address, as 8 hex digits (the plugin's `addressFingerprint`). */
export function addressFingerprint(address: string): string {
	let hash = 0x811c9dc5
	for (const char of address.trim()) {
		hash ^= char.codePointAt(0)!
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash.toString(16).padStart(8, '0')
}

/** Six decimals is about 10 cm: precise enough, and keeps the property short. */
const round = (n: number) => String(Math.round(n * 1e6) / 1e6)

/** The `Location Coordinates` value for a place picked at `address`: `lat, lng #fingerprint`. */
export const formatCoordinates = ({ lat, lng }: Coordinates, address: string) => `${round(lat)}, ${round(lng)} #${addressFingerprint(address)}`

const coordinatesPattern = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:#([0-9a-f]{8}))?\s*$/i

/**
 * @description Reads a `Location Coordinates` value, only when its fingerprint matches `address`
 * (so a map never shows the old place under a changed address).
 * @returns the coordinates, or null
 */
export function parseCoordinates(value: unknown, address: string): Coordinates | null {
	if (typeof value !== 'string') return null
	const m = coordinatesPattern.exec(value)
	if (!m || m[3]?.toLowerCase() !== addressFingerprint(address)) return null
	const lat = Number(m[1])
	const lng = Number(m[2])
	if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
	return { lat, lng }
}

const areaPart = /\b(municipality|kommune|county|region|state|province|district|amt|landsdel)\b/i
const postcodePart = /^[A-Z]{0,2}-?\d{3,5}(?:\s?[A-Z]{2})?$/i
const houseNumberPart = /^\d+\s?[a-z]?$/i

/**
 * @description An OpenStreetMap address shortened to street, postcode and town, country
 * (`11G, Østergade, …, 5492, Denmark` → `Østergade 11G, 5492 Vissenbjerg, Denmark`); other text as written.
 */
export function displayAddress(address: string): string {
	const parts = address.split(',').map((p) => p.trim()).filter(Boolean)
	const postcodeAt = parts.findIndex((p, i) => i > 0 && postcodePart.test(p))
	if (parts.length < 5 || postcodeAt !== parts.length - 2) return address.trim()
	if (!houseNumberPart.test(parts[0]) && !parts.some((p) => areaPart.test(p))) return address.trim()
	const country = parts[parts.length - 1]
	const postcode = parts[postcodeAt]
	let rest = parts.slice(0, postcodeAt).filter((p, i) => i === 0 || p !== country)
	let street = rest[0]
	if (houseNumberPart.test(rest[0]) && rest.length > 1) {
		street = `${rest[1]} ${rest[0]}`
		rest = rest.slice(2)
	} else if (houseNumberPart.test(rest[1] ?? '') && rest.length > 2) {
		street = `${rest[0]}, ${rest[2]} ${rest[1]}`
		rest = rest.slice(3)
	} else rest = rest.slice(1)
	const firstArea = rest.findIndex((p) => areaPart.test(p))
	const places = firstArea !== -1 ? rest.slice(0, firstArea) : rest.length >= 3 ? rest.slice(0, -1) : rest
	const town = places[places.length - 1]
	return [street, town ? `${postcode} ${town}` : postcode, country].join(', ')
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const stringOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** A Nominatim result's short address from its parts (`addressdetails=1`), else a shortened `display_name`. */
export function nominatimAddress(item: Record<string, unknown>): string {
	const display = stringOf(item.display_name) ?? ''
	const parts = isRecord(item.address) ? item.address : null
	if (!parts) return displayAddress(display)
	const road = stringOf(parts.road) ?? stringOf(parts.pedestrian) ?? stringOf(parts.footway) ?? stringOf(parts.square)
	const number = stringOf(parts.house_number)
	const street = road ? (number ? `${road} ${number}` : road) : undefined
	const town = stringOf(parts.city) ?? stringOf(parts.town) ?? stringOf(parts.village) ?? stringOf(parts.hamlet) ?? stringOf(parts.suburb) ?? stringOf(parts.municipality)
	const postcode = stringOf(parts.postcode)
	const country = stringOf(parts.country)
	const name = stringOf(item.name)
	const area = [postcode, town].filter(Boolean).join(' ')
	const pieces = [name && name !== road ? name : undefined, street, area || undefined, country].filter((p): p is string => !!p)
	return pieces.length >= 2 ? pieces.join(', ') : displayAddress(display)
}

/** Nominatim's `jsonv2` response → suggestions. */
export function parseNominatim(body: unknown): PlaceSuggestion[] {
	if (!Array.isArray(body)) return []
	const out: PlaceSuggestion[] = []
	for (const item of body) {
		if (!isRecord(item) || typeof item.display_name !== 'string') continue
		const address = nominatimAddress(item)
		const lat = Number(item.lat)
		const lng = Number(item.lon)
		const [first, ...rest] = address.split(', ')
		out.push({
			title: first,
			detail: rest.join(', ') || undefined,
			address,
			coordinates: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined
		})
	}
	return out
}

/** When the last Nominatim request went out, for its one-a-second rule. */
let lastSearch = 0

/**
 * @description Searches OpenStreetMap for a place (call on Enter, not per keystroke).
 * @param query - what was typed
 * @returns up to six suggestions
 * @throws an Error naming the HTTP status when Nominatim refuses, or the network error
 */
export async function searchPlaces(query: string): Promise<PlaceSuggestion[]> {
	const wait = lastSearch + 1000 - Date.now()
	if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
	lastSearch = Date.now()
	const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&q=${encodeURIComponent(query.trim())}`
	const response = await fetch(url, { headers: { 'Accept-Language': navigator.language || 'en' } })
	if (!response.ok) throw new Error(`OpenStreetMap answered HTTP ${response.status}`)
	return parseNominatim(await response.json())
}
