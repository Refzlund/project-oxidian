import { expect, test } from 'bun:test';
import { addressFingerprint, linkedLocation, locationNames, propIn, type LocationLookup, type LocationNote } from '../src/core/locations';

/** A lookup over notes by name (the link text), ignoring where the link is from. */
const lookupOf = (notes: Record<string, Record<string, unknown>>): LocationLookup => ({
	find: (target): LocationNote | null => (notes[target] ? { fileId: `id:${target}`, path: `Places/${target}.md`, properties: notes[target] } : null)
});

const coords = (address: string, lat: number, lng: number) => `${lat}, ${lng} #${addressFingerprint(address)}`;

test('locationNames: absent and empty read Location alone; a list keeps its order and ends in Location', () => {
	expect(locationNames()).toEqual(['Location']);
	expect(locationNames([])).toEqual(['Location']);
	expect(locationNames(['Place'])).toEqual(['Place', 'Location']);
	expect(locationNames([' Place ', 'place', 'Location', 'Where'])).toEqual(['Place', 'Location', 'Where']);
});

test('the first listed name a note has wins, at every hop, with coordinates under that name', () => {
	const office = 'Østergade 11G, 5492 Vissenbjerg';
	const lookup = lookupOf({
		// The first hop holds its link in Place, and a Location that must lose to it.
		'Meeting room': { Place: '[[Work]]', Location: '[[Elsewhere]]' },
		// The last hop holds the address in Place (any capitals), its coordinates in Place Coordinates.
		Work: { place: office, 'Place Coordinates': coords(office, 55.3, 10.1), 'Location Coordinates': coords(office, 1, 1) },
		Elsewhere: { Location: 'Wrong street 1' }
	});
	const props = ['Place', 'Location'];

	const answer = linkedLocation({ Place: '[[Meeting room]]', Location: 'Ignored road 9' }, 'Calendar/Standup.md', lookup, props);
	expect(answer).toEqual({ place: { address: office, coordinates: { lat: 55.3, lng: 10.1 } }, via: ['id:Meeting room', 'id:Work'] });

	// A note with only the later name still has a place.
	expect(linkedLocation({ Location: '[[Elsewhere]]' }, 'Calendar/Visit.md', lookup, props).place).toEqual({ address: 'Wrong street 1', coordinates: null });
});

test('a blank first-listed name hides a later one, as the calendar reads it', () => {
	const lookup = lookupOf({ Work: { Location: 'Vestergade 2' } });
	expect(linkedLocation({ Place: '', Location: '[[Work]]' }, 'Calendar/A.md', lookup, ['Place']).place).toBeNull();
});

test('without locationProps only Location is read, as before', () => {
	const lookup = lookupOf({
		Work: { Place: 'Place street 1', Location: 'Vestergade 2', 'Location Coordinates': coords('Vestergade 2', 55, 10) }
	});
	expect(linkedLocation({ Place: '[[Work]]' }, 'Calendar/A.md', lookup)).toEqual({ place: null, via: [] });
	const plain = linkedLocation({ Location: '[[Work]]' }, 'Calendar/A.md', lookup);
	expect(plain).toEqual({ place: { address: 'Vestergade 2', coordinates: { lat: 55, lng: 10 } }, via: ['id:Work'] });
	expect(linkedLocation({ Location: '[[Work]]' }, 'Calendar/A.md', lookup, [])).toEqual(plain);
});

test('propIn takes the exact key first, then another letter case, as Obsidian does', () => {
	// Both spellings in one note: Obsidian reads the exact one, whichever comes first in the YAML.
	expect(propIn({ location: 'lower', Location: 'exact' }, 'Location')).toEqual({ key: 'Location', value: 'exact' });
	expect(propIn({ location: 'lower' }, 'Location')).toEqual({ key: 'location', value: 'lower' });
	expect(propIn({ Place: 'x' }, 'Location')).toBeNull();
});
