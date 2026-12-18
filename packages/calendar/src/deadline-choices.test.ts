import { describe, expect, test } from 'bun:test';
import { CUSTOM_DEADLINE, DEADLINE_PRESETS, deadlineChoice, deadlineFieldText, deadlineStartDay, deadlineValue, NO_DEADLINE } from './deadline-choices';
import { parseDeadline } from './deadline';

describe('the Deadline field', () => {
	test("a note's value picks the preset of the same length, else Custom", () => {
		expect(deadlineChoice('')).toBe(NO_DEADLINE);
		expect(deadlineChoice('7')).toBe('7');
		expect(deadlineChoice('1 week')).toBe('7');
		expect(deadlineChoice('2 weeks')).toBe('14');
		expect(deadlineChoice('10')).toBe(CUSTOM_DEADLINE);
		expect(deadlineChoice('3 hours')).toBe(CUSTOM_DEADLINE);
		expect(deadlineChoice('soon')).toBe(CUSTOM_DEADLINE);
	});

	test('a plain number of days is written as a number, anything else as typed', () => {
		expect(deadlineValue(' 7 ')).toBe(7);
		expect(deadlineValue('1.5')).toBe(1.5);
		expect(deadlineValue('2 weeks')).toBe('2 weeks');
	});

	test('every preset round-trips: chosen, written, read back and chosen again', () => {
		for (const preset of DEADLINE_PRESETS) {
			const written = deadlineValue(preset.value);
			expect(typeof written).toBe('number');
			expect(parseDeadline(written)).toBe(Number(preset.value) * 1440);
			expect(deadlineChoice(deadlineFieldText(written))).toBe(preset.value);
		}
	});

	test("the field shows a note's value as text, an unreadable one as written", () => {
		expect(deadlineFieldText(undefined)).toBe('');
		expect(deadlineFieldText(null)).toBe('');
		expect(deadlineFieldText(7)).toBe('7');
		expect(deadlineFieldText(' 2 weeks ')).toBe('2 weeks');
		expect(deadlineFieldText(true)).toBe('true');
	});

	test('the lead-up starts at the start moment less the lead-up, all-day entries at midnight', () => {
		expect(deadlineStartDay('7', '2026-12-31', null)).toBe('2026-12-24');
		expect(deadlineStartDay('1.5', '2026-12-31', null)).toBe('2026-12-29');
		expect(deadlineStartDay('3 hours', '2026-12-31', 15 * 60)).toBe('2026-12-31');
		expect(deadlineStartDay('3 hours', '2026-12-31', 60)).toBe('2026-12-30');
		expect(deadlineStartDay('', '2026-12-31', null)).toBeNull();
		expect(deadlineStartDay('soon', '2026-12-31', null)).toBeNull();
	});
});
