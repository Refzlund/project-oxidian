import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { NoteMerges } from './note-merges';

const owns = (path: string) => path.endsWith('.annotations.md');
/** Both sides added a line at the same place: the line merge clashes there. */
const clash = ['a\n', 'a\ndisk\n', 'a\ndoc\n'] as const;

describe('NoteMerges', () => {
	let logged: ReturnType<typeof spyOn>;
	beforeEach(() => {
		logged = spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => logged.mockRestore());

	test("a path the merge owns gets the merge's text", () => {
		const merges = new NoteMerges();
		merges.register('PDFs', owns, (base, disk, doc, path) => `${path}|${base}|${disk}|${doc}`);
		expect(merges.merge('P.pdf.annotations.md', 'b', 'd', 'o')).toEqual({ text: 'P.pdf.annotations.md|b|d|o' });
	});

	test('a path it does not own merges line by line', () => {
		const merges = new NoteMerges();
		merges.register('PDFs', owns, () => 'never');
		expect(merges.merge('Plain.md', 'a\nx\ny\nb\n', 'A\nx\ny\nb\n', 'a\nx\ny\nB\n')).toEqual({ text: 'A\nx\ny\nB\n' });
		expect(merges.merge('Plain.md', ...clash)).toEqual({ conflict: true });
	});

	test('a merge that answers null stands aside for the line merge, and nothing is logged', () => {
		const merges = new NoteMerges();
		merges.register('PDFs', owns, () => null);
		expect(merges.merge('P.pdf.annotations.md', ...clash)).toEqual({ conflict: true });
		expect(logged).not.toHaveBeenCalled();
	});

	test('a merge that throws is logged with its owner, and the line merge takes over', () => {
		const merges = new NoteMerges();
		merges.register('PDFs', owns, () => {
			throw new Error('bad block');
		});
		expect(merges.merge('P.pdf.annotations.md', 'a\nx\ny\nb\n', 'A\nx\ny\nb\n', 'a\nx\ny\nB\n')).toEqual({ text: 'A\nx\ny\nB\n' });
		expect(logged).toHaveBeenCalledTimes(1);
		expect(String(logged.mock.calls[0][0])).toContain("PDFs's merge of P.pdf.annotations.md failed");
	});

	test('an `owns` that throws is logged and owns nothing: the next registration is asked', () => {
		const merges = new NoteMerges();
		merges.register('broken', () => {
			throw new Error('bad pattern');
		}, () => 'never');
		expect(merges.merge('Plain.md', 'a\nx\ny\nb\n', 'A\nx\ny\nb\n', 'a\nx\ny\nB\n')).toEqual({ text: 'A\nx\ny\nB\n' });
		expect(logged).toHaveBeenCalledTimes(1);
		merges.register('PDFs', owns, () => 'merged');
		expect(merges.merge('P.pdf.annotations.md', 'b', 'd', 'o')).toEqual({ text: 'merged' });
	});

	test("an owner answering null gets the line merge: a later owner of the path isn't asked", () => {
		const merges = new NoteMerges();
		merges.register('first', owns, () => null);
		merges.register('second', owns, () => 'second');
		expect(merges.merge('P.pdf.annotations.md', ...clash)).toEqual({ conflict: true });
	});

	test('the first merge registered for a path wins, and one taken away is no longer asked', () => {
		const merges = new NoteMerges();
		const stopFirst = merges.register('first', owns, () => 'first');
		merges.register('second', owns, () => 'second');
		expect(merges.merge('P.pdf.annotations.md', 'b', 'd', 'o')).toEqual({ text: 'first' });
		stopFirst();
		expect(merges.merge('P.pdf.annotations.md', 'b', 'd', 'o')).toEqual({ text: 'second' });
		// Taken away twice: the second call changes nothing.
		stopFirst();
		expect(merges.merge('P.pdf.annotations.md', 'b', 'd', 'o')).toEqual({ text: 'second' });
	});
});
