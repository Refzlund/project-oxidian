import { describe, expect, test } from 'bun:test'
import {
	FILES_STOPS,
	filesText,
	HOURLY_STOPS,
	hourlyText,
	limitsLine,
	MB,
	MOBILE_DATA_DEFAULTS,
	networkText,
	placeNow,
	SIZE_MARKS,
	SIZE_STOPS,
	sizeText,
	stopIndex,
	withChange
} from './mobile-data'

describe('mobile data: the controls', () => {
	test('the stops are the owner’s, the same the plugin offers', () => {
		expect(SIZE_STOPS.map(sizeText)).toEqual(['Never', '1 MB', '5 MB', '10 MB', '25 MB', '50 MB', '100 MB', '250 MB', 'Always'])
		expect(SIZE_MARKS).toEqual(['Never', '1', '5', '10', '25', '50', '100', '250', 'Always'])
		expect(HOURLY_STOPS.map(hourlyText)).toEqual(['None', '50 MB', '100 MB', '200 MB', '500 MB', '1 GB', 'Unlimited'])
		expect(FILES_STOPS.map(filesText)).toEqual(['10 files', '25 files', '50 files', '100 files', '250 files', '500 files', 'Never'])
	})

	test('the defaults are the contract’s, in decimal bytes', () => {
		expect(MOBILE_DATA_DEFAULTS.home).toEqual({ maxFileBytes: 25_000_000, bytesPerHour: 200_000_000, waitAboveFiles: 100 })
		expect(MOBILE_DATA_DEFAULTS.roaming).toEqual({ maxFileBytes: 'never', bytesPerHour: 0, waitAboveFiles: 0 })
		// Each default sits exactly on a stop, so the screen shows it as it is.
		expect(SIZE_STOPS[stopIndex(SIZE_STOPS, MOBILE_DATA_DEFAULTS.home.maxFileBytes)]).toBe(25 * MB)
		expect(HOURLY_STOPS[stopIndex(HOURLY_STOPS, MOBILE_DATA_DEFAULTS.roaming.bytesPerHour)]).toBe(0)
	})

	test('a value off the stops shows at the nearest number, never at a word', () => {
		expect(stopIndex(SIZE_STOPS, 30 * MB)).toBe(4)
		expect(stopIndex(SIZE_STOPS, 'always')).toBe(8)
		expect(stopIndex(SIZE_STOPS, 'never')).toBe(0)
		// Far above the largest size is still a size.
		expect(stopIndex(SIZE_STOPS, 5000 * MB)).toBe(7)
		expect(stopIndex(FILES_STOPS, 0)).toBe(0)
		expect(stopIndex(HOURLY_STOPS, 'unlimited')).toBe(6)
	})

	test('one change keeps everything else, an off-stop value included', () => {
		const settings = { ...MOBILE_DATA_DEFAULTS, home: { ...MOBILE_DATA_DEFAULTS.home, bytesPerHour: 123 * MB } }
		const next = withChange(settings, 'home', 'maxFileBytes', 'always')
		expect(next.home).toEqual({ maxFileBytes: 'always', bytesPerHour: 123 * MB, waitAboveFiles: 100 })
		expect(next.roaming).toBe(settings.roaming)
	})

	test('the network line and which limits apply now', () => {
		expect(networkText('mobile')).toBe('Mobile data · at home')
		expect(networkText('roaming')).toBe('Roaming')
		expect(networkText('wifi')).toBe('Wi-Fi')
		expect(networkText('offline')).toBe('No connection')
		expect(placeNow('roaming')).toBe('roaming')
		expect(placeNow('mobile')).toBe('home')
	})

	test('a place’s limits in one line', () => {
		expect(limitsLine(MOBILE_DATA_DEFAULTS.home)).toBe('Files up to 25 MB · 200 MB an hour')
		expect(limitsLine(MOBILE_DATA_DEFAULTS.roaming)).toBe('Nothing on mobile data')
		expect(limitsLine({ maxFileBytes: 'always', bytesPerHour: 'unlimited', waitAboveFiles: 'never' })).toBe('Files of any size · no hourly limit')
		expect(limitsLine({ maxFileBytes: 'always', bytesPerHour: 1000 * MB, waitAboveFiles: 10 })).toBe('Files of any size · 1 GB an hour')
	})
})
