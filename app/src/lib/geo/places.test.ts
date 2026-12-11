/*
	The port must agree with the plugin byte for byte: Obsidian ignores coordinates whose
	fingerprint doesn't match its own. These tests import the plugin's own code to compare.
*/
import { describe, expect, test } from 'bun:test'
import * as plugin from '../../../../plugin/src/features/locations/geo'
import * as pluginPlaces from '../../../../plugin/src/features/locations/places'
import { addressFingerprint, displayAddress, formatCoordinates, nominatimAddress, parseCoordinates, parseNominatim } from './places'

const ADDRESSES = [
	'Stationsvej 11, 5492 Vissenbjerg, Denmark',
	'Østergade 11G, 5492 Vissenbjerg, Denmark',
	'  Damrak 1, 1012 LG Amsterdam, Netherlands  ',
	'1, Unter den Linden, Mitte, Berlin, 10117, Deutschland',
	'Café Ny',
	'',
	'東京都千代田区千代田1-1',
	'Straße des 17. Juni 135, 10623 Berlin',
	'🏔️ Trysil, Norway',
	'Rue de Rivoli, 75001 Paris, France',
	'1600 Amphitheatre Pkwy, Mountain View, CA 94043, USA',
	'Plaza Mayor, 28012 Madrid, España',
	'Nørrebrogade 1, st. tv., 2200 København N, Danmark',
	'Москва, Красная площадь',
	'São Paulo',
	'Kongens Nytorv 3\t, 1050 København',
	'a',
	'11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark',
	'Rijksmuseum, 1, Museumstraat, Amsterdam, Noord-Holland, Nederland, 1071 XX, Nederland',
	'𝔘𝔫𝔦𝔠𝔬𝔡𝔢 street 9'
]

describe('the address fingerprint matches the plugin', () => {
	test('on 20 addresses, including empty, emoji and astral characters', () => {
		expect(ADDRESSES.length).toBe(20)
		for (const address of ADDRESSES) expect(addressFingerprint(address)).toBe(plugin.addressFingerprint(address))
	})

	test('the coordinates value is written as the plugin writes it, and reads back', () => {
		for (const address of ADDRESSES) {
			const place = { lat: 55.384812345, lng: -10.1373 }
			expect(formatCoordinates(place, address)).toBe(plugin.formatCoordinates(place, address))
			expect(parseCoordinates(formatCoordinates(place, address), address)).toEqual(plugin.parseCoordinates(plugin.formatCoordinates(place, address), address))
		}
	})

	test('coordinates saved for another address are ignored', () => {
		const value = formatCoordinates({ lat: 1, lng: 2 }, 'Old street 1')
		expect(parseCoordinates(value, 'New street 2')).toBeNull()
		expect(parseCoordinates(value, 'Old street 1')).toEqual({ lat: 1, lng: 2 })
	})
})

describe('addresses read as the plugin reads them', () => {
	test('displayAddress', () => {
		for (const address of ADDRESSES) expect(displayAddress(address)).toBe(plugin.displayAddress(address))
	})

	test('Nominatim results', () => {
		const body = [
			{ display_name: '11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark', lat: '55.38', lon: '10.13', address: { road: 'Østergade', house_number: '11G', village: 'Vissenbjerg', postcode: '5492', country: 'Denmark' } },
			{ display_name: 'Rijksmuseum, 1, Museumstraat, Amsterdam, Noord-Holland, Nederland, 1071 XX, Nederland', name: 'Rijksmuseum', lat: '52.36', lon: '4.88', address: { road: 'Museumstraat', house_number: '1', city: 'Amsterdam', postcode: '1071 XX', country: 'Nederland' } },
			{ display_name: '1, Unter den Linden, Mitte, Berlin, 10117, Deutschland', lat: 'x', lon: '13.4' },
			{ nope: true }
		]
		for (const item of body.slice(0, 3)) expect(nominatimAddress(item)).toBe(pluginPlaces.nominatimAddress(item))
		const ours = parseNominatim(body)
		const theirs = pluginPlaces.parseNominatim(body)
		expect(ours.map((s) => [s.title, s.detail, s.address, s.coordinates])).toEqual(theirs.map((s) => [s.title, s.detail, s.address, s.coordinates]))
		expect(ours[2].coordinates).toBeUndefined()
	})
})
