import { describe, expect, test } from 'bun:test'
import {
	addressFingerprint,
	addressOf,
	clampZoom,
	coordinatesKeyFor,
	displayAddress,
	mapsQuery,
	utm32ToLatLng,
	embedUrl,
	formatCoordinates,
	mapOptions,
	mapsLink,
	parseCoordinates
} from './geo'

describe('coordinates', () => {
	const at = (address: string) => `#${addressFingerprint(address)}`

	test('parses latitude, longitude saved for the same address', () => {
		expect(parseCoordinates(`52.3731, 4.8926 ${at('Damrak 1')}`, 'Damrak 1')).toEqual({ lat: 52.3731, lng: 4.8926 })
		expect(parseCoordinates(`-33.86,151.2${at('Sydney')}`, ' Sydney ')).toEqual({ lat: -33.86, lng: 151.2 })
	})

	test('coordinates saved for another address are ignored', () => {
		expect(parseCoordinates(`52.37, 4.89 ${at('Amsterdam')}`, 'Paris')).toBeNull()
		expect(parseCoordinates('52.37, 4.89', 'Amsterdam')).toBeNull()
	})

	test('rejects anything else', () => {
		const a = at('A')
		expect(parseCoordinates('Damrak 1', 'A')).toBeNull()
		expect(parseCoordinates(`91, 4 ${a}`, 'A')).toBeNull()
		expect(parseCoordinates(`52, 181 ${a}`, 'A')).toBeNull()
		expect(parseCoordinates(52, 'A')).toBeNull()
		expect(parseCoordinates(undefined, 'A')).toBeNull()
	})

	test('formats to six decimals and back', () => {
		const text = formatCoordinates({ lat: 52.37316912345, lng: 4.8926601 }, 'Damrak 1')
		expect(text).toBe(`52.373169, 4.89266 ${at('Damrak 1')}`)
		expect(parseCoordinates(text, 'Damrak 1')).toEqual({ lat: 52.373169, lng: 4.89266 })
	})

	test('fingerprints differ per address and ignore surrounding spaces', () => {
		expect(addressFingerprint('Amsterdam')).toMatch(/^[0-9a-f]{8}$/)
		expect(addressFingerprint('Amsterdam')).not.toBe(addressFingerprint('Paris'))
		expect(addressFingerprint(' Amsterdam ')).toBe(addressFingerprint('Amsterdam'))
	})

	test('the coordinates property is named after the location property', () => {
		expect(coordinatesKeyFor(' Location ')).toBe('Location Coordinates')
	})
})

describe('addresses', () => {
	test('text and numbers are addresses; empty values are not', () => {
		expect(addressOf(' Damrak 1, Amsterdam ')).toBe('Damrak 1, Amsterdam')
		expect(addressOf(1012)).toBe('1012')
		expect(addressOf('  ')).toBeNull()
		expect(addressOf(null)).toBeNull()
		expect(addressOf(['a'])).toBeNull()
	})
})

describe('Google Maps addresses', () => {
	test('a link searches for the address (so Google shows it by its address, not as coordinates)', () => {
		expect(mapsLink({ address: 'Damrak 1, Amsterdam' })).toBe(
			'https://www.google.com/maps/search/?api=1&query=Damrak%201%2C%20Amsterdam'
		)
		expect(mapsLink({ address: 'Damrak 1', coordinates: { lat: 52.37, lng: 4.89 } })).toBe(
			'https://www.google.com/maps/search/?api=1&query=Damrak%201'
		)
		expect(mapsLink({ address: '', coordinates: { lat: 52.37, lng: 4.89 } })).toBe(
			'https://www.google.com/maps/search/?api=1&query=52.37%2C4.89'
		)
	})

	test('Google is asked for the short address, without a Danish floor and door', () => {
		expect(mapsQuery({ address: 'Østergade 11G, kl. 1, 5492 Vissenbjerg, Denmark' })).toBe('Østergade 11G, 5492 Vissenbjerg, Denmark')
		expect(mapsQuery({ address: 'Jagtvej 120, 1. 101, 2200 København N, Denmark' })).toBe('Jagtvej 120, 2200 København N, Denmark')
		expect(mapsQuery({ address: 'Stadion Allé 26, st. tv, 8000 Aarhus C, Denmark' })).toBe('Stadion Allé 26, 8000 Aarhus C, Denmark')
		expect(mapsQuery({ address: 'Damrak 1, 1012 LG Amsterdam, Netherlands' })).toBe('Damrak 1, 1012 LG Amsterdam, Netherlands')
		expect(mapsQuery({ address: 'Fore Street 1, St Ives, TR26 1AA, United Kingdom' })).toBe(
			'Fore Street 1, St Ives, TR26 1AA, United Kingdom'
		)
		expect(
			mapsQuery({
				address: '11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark'
			})
		).toBe('Østergade 11G, 5492 Vissenbjerg, Denmark')
	})
})

describe('addresses as shown', () => {
	test("OpenStreetMap's long names become street, postcode and town, country", () => {
		expect(
			displayAddress('11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark')
		).toBe('Østergade 11G, 5492 Vissenbjerg, Denmark')
		expect(displayAddress('5, Damrak, Burgwallen-Oude Zijde, Amsterdam, Noord-Holland, 1012 LG, Nederland')).toBe(
			'Damrak 5, 1012 LG Amsterdam, Nederland'
		)
		expect(displayAddress('1, Unter den Linden, Mitte, Berlin, 10117, Deutschland')).toBe(
			'Unter den Linden 1, 10117 Berlin, Deutschland'
		)
	})

	test('anything else is shown as written', () => {
		expect(displayAddress('Østergade 11G, 5492 Vissenbjerg, Denmark')).toBe('Østergade 11G, 5492 Vissenbjerg, Denmark')
		expect(displayAddress('Damrak 1, 1012 LG Amsterdam, Netherlands')).toBe('Damrak 1, 1012 LG Amsterdam, Netherlands')
		expect(displayAddress('  Home  ')).toBe('Home')
		expect(displayAddress('Hotel X, Vestergade 3, Odense C, 5000, Denmark')).toBe('Hotel X, Vestergade 3, Odense C, 5000, Denmark')
		expect(displayAddress('Building 2, Floor 3, 10 Main Road, Springfield, 12345, USA')).toBe(
			'Building 2, Floor 3, 10 Main Road, Springfield, 12345, USA'
		)
	})
})

describe('Danish register coordinates', () => {
	test('UTM zone 32N becomes latitude and longitude', () => {
		const { lat, lng } = utm32ToLatLng(572052.76, 6138172.48)
		// Østergade 11G, Vissenbjerg: Google Maps shows 55.384539, 10.137307.
		expect(lat).toBeCloseTo(55.384539, 5)
		expect(lng).toBeCloseTo(10.137307, 5)
	})

	test('an embedded map needs no key and has a zoom', () => {
		expect(embedUrl({ address: 'A & B' }, 12)).toBe('https://maps.google.com/maps?q=A%20%26%20B&z=12&output=embed')
	})
})

describe('map options', () => {
	test('reads map, size and zoom', () => {
		expect(mapOptions([])).toEqual({ map: false })
		expect(mapOptions(['map', '400x300', 'z12'])).toEqual({ map: true, size: { width: 400, height: 300 }, zoom: 12 })
		expect(mapOptions(['MAP', 'zoom=8'])).toEqual({ map: true, zoom: 8 })
		expect(mapOptions(['zoom 30'])).toEqual({ map: false, zoom: 21 })
		expect(mapOptions(['circle', 'mapx'])).toEqual({ map: false })
	})

	test('zoom stays between 1 and 21', () => {
		expect(clampZoom(0)).toBe(1)
		expect(clampZoom(25)).toBe(21)
		expect(clampZoom(14.6)).toBe(15)
	})
})
