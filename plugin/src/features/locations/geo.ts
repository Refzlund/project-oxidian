import { parseSizeOption, type ReferenceSize } from '../variables/reference'

/** The "Location" property type's ID (see property-widget.ts). */
export const locationWidgetType = 'oxidian-location'

export interface Coordinates {
	lat: number
	lng: number
}

/** A picked place: its address as saved in the property, and where it is when known. */
export interface Place {
	address: string
	coordinates?: Coordinates
}

const coordinatesPattern = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:#([0-9a-f]{8}))?\s*$/i

/**
 * The coordinates saved for `address` in the hidden coordinates property: `52.3731, 4.8926 #1a2b3c4d`
 * (latitude, longitude, and a short fingerprint of the address they were picked for). Null for anything
 * else, and when the address has changed since (edited in a Bases cell, in source mode, by sync…), so a
 * map never shows the old place under a new address.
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

/** The coordinates property's value for a place picked at `address`. */
export const formatCoordinates = ({ lat, lng }: Coordinates, address: string) =>
	`${round(lat)}, ${round(lng)} #${addressFingerprint(address)}`

/** FNV-1a of the trimmed address, as 8 hex digits. */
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

/** Where a Location property keeps its coordinates: `Location` → `Location Coordinates`. */
export const coordinatesKeyFor = (property: string) => `${property.trim()} Coordinates`

/** The text of a location value, or null when it has none. */
export function addressOf(value: unknown): string | null {
	if (typeof value !== 'string' && typeof value !== 'number') return null
	const text = String(value).trim()
	return text || null
}

/** Parts of an address that name an area rather than the place: municipalities, regions, counties… */
const areaPart = /\b(municipality|kommune|county|region|state|province|district|amt|landsdel)\b/i
const postcodePart = /^[A-Z]{0,2}-?\d{3,5}(?:\s?[A-Z]{2})?$/i
const houseNumberPart = /^\d+\s?[a-z]?$/i

/**
 * An address as shown: the street, number, postcode, town and country, without the areas around it.
 * Addresses from OpenStreetMap list every area (`11G, Østergade, Fuglsang, Vissenbjerg, Assens
 * Municipality, Region of Southern Denmark, 5492, Denmark`); those become `Østergade 11G, 5492
 * Vissenbjerg, Denmark`. Anything that doesn't look like one is shown as written.
 */
export function displayAddress(address: string): string {
	const parts = address.split(',').map((p) => p.trim()).filter(Boolean)
	const postcodeAt = parts.findIndex((p, i) => i > 0 && postcodePart.test(p))
	// OpenStreetMap's form: many parts, the postcode on its own just before the country, and it starts
	// with a bare house number or lists a municipality or region. Anything else is left as written.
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
		// A named place: `Rijksmuseum, 1, Museumstraat, …`.
		street = `${rest[0]}, ${rest[2]} ${rest[1]}`
		rest = rest.slice(3)
	} else rest = rest.slice(1)
	// The town is the last part before the areas (municipality, region…). Without those: the last part, or
	// with three or more (district, town, state) the one before it (`Mitte, Berlin` → Berlin;
	// `Burgwallen-Oude Zijde, Amsterdam, Noord-Holland` → Amsterdam).
	const firstArea = rest.findIndex((p) => areaPart.test(p))
	const places = firstArea !== -1 ? rest.slice(0, firstArea) : rest.length >= 3 ? rest.slice(0, -1) : rest
	const town = places[places.length - 1]
	return [street, town ? `${postcode} ${town}` : postcode, country].join(', ')
}

/** A Danish unit (`kl.`, `st. tv`, `1. th`, `2. 101`): Google Maps doesn't know units. */
const danishUnitPart = /^(kl|st|k\d|\d{1,2})\.?(\s+\S{1,4})?$/i

/**
 * What Google Maps is asked to look for: the address as shown, without a Danish floor and door, so Google
 * shows the place under its address (coordinates would show as `55°23'04.3"N …`). Coordinates only when
 * there's no address.
 */
export function mapsQuery(place: Place): string {
	const shown = displayAddress(place.address)
	if (!shown && place.coordinates) return `${place.coordinates.lat},${place.coordinates.lng}`
	const parts = shown.split(',').map((p) => p.trim())
	// Only Danish addresses: elsewhere such a part can be a place (`St Ives`).
	if (parts.length >= 3 && /^(denmark|danmark)$/i.test(parts[parts.length - 1])) {
		const kept = parts.filter((p, i) => i === 0 || i === parts.length - 1 || !danishUnitPart.test(p))
		return kept.join(', ')
	}
	return shown
}

/** Opens Google Maps at the place (in the browser, or the Maps app on a phone). */
export function mapsLink(place: Place): string {
	return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery(place))}`
}

/** A Google map of the place to show in a note. Needs no API key. */
export function embedUrl(place: Place, zoom: number): string {
	return `https://maps.google.com/maps?q=${encodeURIComponent(mapsQuery(place))}&z=${zoom}&output=embed`
}

/**
 * Danish register coordinates (ETRS89 / UTM zone 32N, EPSG:25832, in metres) as latitude and longitude.
 * The inverse transverse Mercator series (Krüger), on the GRS80 ellipsoid; ETRS89 and WGS84 differ by
 * well under a metre here.
 */
export function utm32ToLatLng(easting: number, northing: number): Coordinates {
	const a = 6378137
	const f = 1 / 298.257222101
	const k0 = 0.9996
	const lon0 = (9 * Math.PI) / 180
	const n = f / (2 - f)
	const A = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64)
	const beta = [
		n / 2 - (2 / 3) * n ** 2 + (37 / 96) * n ** 3,
		n ** 2 / 48 + n ** 3 / 15,
		(17 / 480) * n ** 3
	]
	const delta = [2 * n - (2 / 3) * n ** 2 - 2 * n ** 3, (7 / 3) * n ** 2 - (8 / 5) * n ** 3, (56 / 15) * n ** 3]
	const xi = northing / (k0 * A)
	const eta = (easting - 500000) / (k0 * A)
	let xi1 = xi
	let eta1 = eta
	for (let j = 1; j <= 3; j++) {
		xi1 -= beta[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta)
		eta1 -= beta[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta)
	}
	const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1))
	let lat = chi
	for (let j = 1; j <= 3; j++) lat += delta[j - 1] * Math.sin(2 * j * chi)
	const lng = lon0 + Math.atan(Math.sinh(eta1) / Math.cos(xi1))
	return { lat: (lat * 180) / Math.PI, lng: (lng * 180) / Math.PI }
}

export interface MapOptions {
	/** `map`: show a map for any value, not only Location properties. */
	map: boolean
	size?: ReferenceSize
	zoom?: number
}

const zoomOption = /^(?:z|zoom\s*=?\s*)(\d{1,2})$/i

/** Reads a map reference's options (`{{Location|map|400x300|z12}}`); unknown ones are ignored. */
export function mapOptions(options: readonly string[]): MapOptions {
	const result: MapOptions = { map: false }
	for (const option of options) {
		const text = option.trim()
		if (/^map$/i.test(text)) {
			result.map = true
			continue
		}
		const size = parseSizeOption(text)
		if (size) {
			result.size = size
			continue
		}
		const zoom = zoomOption.exec(text)
		if (zoom) result.zoom = clampZoom(Number(zoom[1]))
	}
	return result
}

export const clampZoom = (zoom: number) => Math.min(21, Math.max(1, Math.round(zoom)))
