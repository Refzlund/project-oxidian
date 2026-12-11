import { describe, expect, test } from 'bun:test'
import {
	googleError,
	parseAdressevaelger,
	parseDanishUnit,
	parseDarLookup,
	parseDarUnits,
	parseGoogleDetails,
	parseGoogleSuggestions,
	parseNominatim
} from './places'

test('Google error messages', () => {
	expect(googleError({ error: { code: 403, message: 'API key not valid.' } })).toBe('API key not valid.')
	expect(googleError(null)).toBeUndefined()
})

describe('Google', () => {
	test('place predictions become suggestions; query predictions are left out', () => {
		const body = {
			suggestions: [
				{
					placePrediction: {
						placeId: 'abc',
						text: { text: 'Amoeba Music, Haight Street, San Francisco, CA, USA' },
						structuredFormat: {
							mainText: { text: 'Amoeba Music' },
							secondaryText: { text: 'Haight Street, San Francisco, CA, USA' }
						}
					}
				},
				{ queryPrediction: { text: { text: 'Amoeba' } } },
				{ placePrediction: { placeId: 'def', text: { text: 'Somewhere' } } },
				{ placePrediction: { text: { text: 'No id' } } }
			]
		}
		expect(parseGoogleSuggestions(body)).toEqual([
			{
				source: 'google',
				title: 'Amoeba Music',
				detail: 'Haight Street, San Francisco, CA, USA',
				address: 'Amoeba Music, Haight Street, San Francisco, CA, USA',
				googlePlaceId: 'abc'
			},
			{ source: 'google', title: 'Somewhere', detail: undefined, address: 'Somewhere', googlePlaceId: 'def' }
		])
	})

	test('unexpected responses give no suggestions', () => {
		expect(parseGoogleSuggestions(null)).toEqual([])
		expect(parseGoogleSuggestions({})).toEqual([])
		expect(parseGoogleSuggestions({ suggestions: 'x' })).toEqual([])
	})

	test('details give the formatted address and coordinates', () => {
		expect(
			parseGoogleDetails({ formattedAddress: 'Damrak 1, 1012 LG Amsterdam', location: { latitude: 52.37, longitude: 4.89 } }, 'Damrak')
		).toEqual({ address: 'Damrak 1, 1012 LG Amsterdam', coordinates: { lat: 52.37, lng: 4.89 } })
		expect(parseGoogleDetails({}, 'Damrak')).toEqual({ address: 'Damrak' })
	})
})

describe('OpenStreetMap', () => {
	test('results are saved short: street and number, postcode and town, country', () => {
		const body = [
			{
				display_name: '11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark',
				name: '',
				lat: '55.3845',
				lon: '10.1373',
				address: {
					house_number: '11G',
					road: 'Østergade',
					hamlet: 'Fuglsang',
					village: 'Vissenbjerg',
					municipality: 'Assens Municipality',
					state: 'Region of Southern Denmark',
					postcode: '5492',
					country: 'Denmark'
				}
			},
			{
				display_name: 'Rijksmuseum, 1, Museumstraat, Amsterdam, Noord-Holland, Nederland, 1071 XX, Nederland',
				name: 'Rijksmuseum',
				lat: '52.36',
				lon: '4.88',
				address: { road: 'Museumstraat', house_number: '1', city: 'Amsterdam', postcode: '1071 XX', country: 'Nederland' }
			},
			{ name: 'no display name' }
		]
		expect(parseNominatim(body)).toEqual([
			{
				source: 'openstreetmap',
				title: 'Østergade 11G',
				detail: '5492 Vissenbjerg, Denmark',
				address: 'Østergade 11G, 5492 Vissenbjerg, Denmark',
				coordinates: { lat: 55.3845, lng: 10.1373 }
			},
			{
				source: 'openstreetmap',
				title: 'Rijksmuseum',
				detail: 'Museumstraat 1, 1071 XX Amsterdam, Nederland',
				address: 'Rijksmuseum, Museumstraat 1, 1071 XX Amsterdam, Nederland',
				coordinates: { lat: 52.36, lng: 4.88 }
			}
		])
	})

	test('without address parts, the long name is shortened', () => {
		const [found] = parseNominatim([
			{
				display_name: '11G, Østergade, Fuglsang, Vissenbjerg, Assens Municipality, Region of Southern Denmark, 5492, Denmark',
				lat: '1',
				lon: '2'
			}
		])
		expect(found.address).toBe('Østergade 11G, 5492 Vissenbjerg, Denmark')
	})

	test('unexpected responses give no suggestions', () => {
		expect(parseNominatim({})).toEqual([])
	})
})

describe('Danish address register', () => {
	test('addresses and house numbers can be picked; streets fill in the field', () => {
		const body = {
			status: 'ok',
			fund: [
				{ type: 'adresse', id: 'a1', titel: 'Jagtvej 120, 1. 101, 2200 København N', husnummerId: 'h1' },
				{ type: 'husnummer', id: 'h2', titel: 'Østergade 11G, 5492 Vissenbjerg', vejnavn: 'Østergade', husnummer: '11G' },
				{ type: 'navngivenvejpostnummer', id: 'n1', titel: 'Sankt Kjelds Gade 2100 København Ø', vejnavn: 'Sankt Kjelds Gade', postnr: '2100', postdistrikt: 'København Ø' },
				{ type: 'vejnavn', titel: 'Østergade', vejNavn: 'Østergade' },
				{ type: 'vejnavnhusnummer', titel: 'Christian 8.s Vej 8', vejNavn: 'Christian 8.s Vej', husNummer: '8' },
				{ type: 'adresse', titel: 'No id' }
			]
		}
		expect(parseAdressevaelger(body)).toEqual([
			{
				source: 'dar',
				title: 'Jagtvej 120',
				detail: '1. 101, 2200 København N',
				address: 'Jagtvej 120, 1. 101, 2200 København N, Denmark',
				dar: { kind: 'adresse', id: 'a1' }
			},
			{
				source: 'dar',
				title: 'Østergade 11G',
				detail: '5492 Vissenbjerg',
				address: 'Østergade 11G, 5492 Vissenbjerg, Denmark',
				dar: { kind: 'husnummer', id: 'h2' }
			},
			{
				source: 'dar',
				title: 'Sankt Kjelds Gade',
				detail: '2100 København Ø',
				address: 'Sankt Kjelds Gade , 2100 København Ø',
				refine: { text: 'Sankt Kjelds Gade , 2100 København Ø', cursor: 18 }
			},
			{ source: 'dar', title: 'Østergade', address: 'Østergade', refine: { text: 'Østergade ', cursor: 10 } },
			{
				source: 'dar',
				title: 'Christian 8.s Vej 8',
				address: 'Christian 8.s Vej 8',
				refine: { text: 'Christian 8.s Vej 8, ', cursor: 21 }
			}
		])
		expect(parseAdressevaelger({ status: 'error' })).toEqual([])
	})

	test("a lookup gives the official address and its entrance's coordinates", () => {
		const place = parseDarLookup(
			{
				status: 'ok',
				adresse: {
					adressebetegnelse: 'Østergade 11G, kl. 1, 5492 Vissenbjerg',
					husnummer: { adgangsadressebetegnelse: 'Østergade 11G, 5492 Vissenbjerg', adgangspunkt: { koordinater: { x: 572052.76, y: 6138172.48 } } }
				}
			},
			'fallback'
		)
		expect(place.address).toBe('Østergade 11G, kl. 1, 5492 Vissenbjerg, Denmark')
		expect(place.coordinates!.lat).toBeCloseTo(55.384539, 5)
		expect(place.coordinates!.lng).toBeCloseTo(10.137307, 5)
		const house = parseDarLookup(
			{ status: 'ok', husnummer: { adgangsadressebetegnelse: 'Østergade 11G, 5492 Vissenbjerg' } },
			'fallback'
		)
		expect(house).toEqual({ address: 'Østergade 11G, 5492 Vissenbjerg, Denmark' })
		expect(parseDarLookup(null, 'fallback')).toEqual({ address: 'fallback' })
	})
})

describe('Danish floor and door', () => {
	test('read after the house number, written the Danish ways', () => {
		expect(parseDanishUnit('Østergade 11g st. 8')).toEqual({ floor: 'st', door: '8' })
		expect(parseDanishUnit('Østergade 11G, st. 8, 5492')).toEqual({ floor: 'st', door: '8' })
		expect(parseDanishUnit('Jagtvej 120 1 101 2200')).toEqual({ floor: '1', door: '101' })
		expect(parseDanishUnit('Vestergade 3, 2. th')).toEqual({ floor: '2', door: 'th' })
		expect(parseDanishUnit('Vestergade 3 2. sal tv')).toEqual({ floor: '2', door: 'tv' })
		expect(parseDanishUnit('Nørregade 4 kl')).toEqual({ floor: 'kl', door: undefined })
		expect(parseDanishUnit('Østergade 11 st.tv')).toEqual({ floor: 'st', door: 'tv' })
		expect(parseDanishUnit('Jagtvej 120 1.th')).toEqual({ floor: '1', door: 'th' })
		expect(parseDanishUnit('Jagtvej 120 1.th.')).toEqual({ floor: '1', door: 'th' })
		expect(parseDanishUnit('Østergade 11 st.tv.')).toEqual({ floor: 'st', door: 'tv' })
		expect(parseDanishUnit('Jagtvej 120 1. th.')).toEqual({ floor: '1', door: 'th' })
		expect(parseDanishUnit('Vej 4 2.sal')).toEqual({ floor: '2', door: undefined })
		expect(parseDanishUnit('Vej 4 2. sal tv')).toEqual({ floor: '2', door: 'tv' })
		expect(parseDanishUnit('Vej 4 st')).toEqual({ floor: 'st', door: undefined })
		expect(parseDanishUnit('Vej 3 01 tv')).toEqual({ floor: '1', door: 'tv' })
		expect(parseDanishUnit('Jagtvej 120 st 2200')).toEqual({ floor: 'st', door: undefined })
		expect(parseDanishUnit('Jagtvej 120 st, 2200 København N')).toEqual({ floor: 'st', door: undefined })
		expect(parseDanishUnit('Jagtvej 120 1. 101, 2200')).toEqual({ floor: '1', door: '101' })
		expect(parseDanishUnit('Vej 1 A')).toBeNull()
		expect(parseDanishUnit('Christian 8.s Vej 8')).toBeNull()
	})

	test('a postcode or town is not a floor', () => {
		expect(parseDanishUnit('Østergade 11G')).toBeNull()
		expect(parseDanishUnit('Østergade 11 5492')).toBeNull()
		expect(parseDanishUnit('Østergade 11G, 5492 Vissenbjerg')).toBeNull()
		expect(parseDanishUnit('Jagtvej 120, 2200 København N')).toBeNull()
	})

	test("a house number's flats on that floor and door", () => {
		const body = {
			status: 'ok',
			adresser: [
				{ id_lokalid: 'k1', adressebetegnelse: 'Østergade 11G, kl. 1, 5492 Vissenbjerg', etagebetegnelse: 'kl', doerbetegnelse: '1' },
				{ id_lokalid: 's8', adressebetegnelse: 'Østergade 11G, st. 8, 5492 Vissenbjerg', etagebetegnelse: 'st', doerbetegnelse: '8' },
				{ id_lokalid: 's9', adressebetegnelse: 'Østergade 11G, st. 9, 5492 Vissenbjerg', etagebetegnelse: 'st', doerbetegnelse: '9' }
			]
		}
		expect(parseDarUnits(body, { floor: 'st', door: '8' })).toEqual([
			{
				source: 'dar',
				title: 'Østergade 11G',
				detail: 'st. 8, 5492 Vissenbjerg',
				address: 'Østergade 11G, st. 8, 5492 Vissenbjerg, Denmark',
				dar: { kind: 'adresse', id: 's8' }
			}
		])
		expect(parseDarUnits(body, { floor: 'st' }).map((s) => s.dar!.id)).toEqual(['s8', 's9'])
		expect(parseDarUnits(null, { floor: 'st' })).toEqual([])
	})
})

describe('a town typed by name after a Danish address', () => {
	test('is split off; a floor or door, a postcode or a lone street is not a town', async () => {
		const { townFilter } = await import('./places')
		expect(townFilter('Odensevej 18, Glamsbjerg')).toEqual({ search: 'Odensevej 18', town: 'Glamsbjerg' })
		expect(townFilter('Odensevej 18, Glams ')).toEqual({ search: 'Odensevej 18', town: 'Glams' })
		expect(townFilter('Odensevej 18,')).toBeNull()
		expect(townFilter('Odensevej 18, 5620')).toBeNull()
		expect(townFilter('Odensevej 18, st. th')).toBeNull()
		expect(townFilter('Odensevej 18, kl')).toBeNull()
		expect(townFilter('Odensevej 18')).toBeNull()
	})

	test('matches the town after the street, by the start of its words, never the street itself', async () => {
		const { inTown } = await import('./places')
		const glamsbjerg = { source: 'dar', title: 'Odensevej 18', detail: 'Glamsdalen, 5620 Glamsbjerg', address: 'Odensevej 18, Glamsdalen, 5620 Glamsbjerg, Denmark' } as const
		const roskilde = { source: 'dar', title: 'Odensevej 18', detail: 'Himmelev, 4000 Roskilde', address: 'Odensevej 18, Himmelev, 4000 Roskilde, Denmark' } as const
		expect(inTown(glamsbjerg, 'Glamsbjerg')).toBe(true)
		expect(inTown(glamsbjerg, 'glams')).toBe(true)
		expect(inTown(roskilde, 'Glamsbjerg')).toBe(false)
		// The street is Odensevej; the town Odense must not match it.
		expect(inTown(roskilde, 'Odense')).toBe(false)
	})
})
