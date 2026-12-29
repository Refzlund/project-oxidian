import { recordOf } from '@oxidian/notes';
import { LiveText, type LiveTextView } from '@oxidian/sync-client';
import { until, type TestDevice } from './harness';

/**
 * A drawing's, spreadsheet's or PDF's view of its note: it shows each record by its first line that can be read, and writes a line of one
 * whole, in the place of all it had (as drawings do).
 */
export class RecordView implements LiveTextView {
	live!: LiveText;
	readonly recordOf = recordOf;
	#data = '';
	readonly #unsent = new Map<string, string>();

	/** This person's change of one record. */
	write(line: string): void {
		this.#unsent.set(recordOf(line)!, line);
		this.#data = written(this.#data, line);
		this.live.changed();
	}
	/** The line this person sees a record by. */
	shows(of: string): string | undefined {
		return this.#data.split('\n').find((line) => recordOf(line) === recordOf(of));
	}
	text(): string {
		return this.#data;
	}
	incoming(text: string): boolean {
		this.#data = [...this.#unsent.values()].reduce(written, text);
		return this.#data !== text;
	}
	sent(): void {
		this.#unsent.clear();
	}
}

/** `text` with `line` in the place of every line its record has. The last one of the block, if it has none. */
export function written(text: string, line: string): string {
	const lines = text.split('\n');
	const at = lines.findIndex((one) => recordOf(one) === recordOf(line));
	if (at < 0) {
		lines.splice(lines.lastIndexOf('```'), 0, line);
		return lines.join('\n');
	}
	const others = lines.filter((one, i) => i === at || recordOf(one) !== recordOf(line));
	return others.map((one, i) => (i === at ? line : one)).join('\n');
}

/** The note at `path` open on `device` in the view it is made for. */
export async function inItsView(device: TestDevice, path: string) {
	const view = new RecordView();
	const note = (await device.engine.openNote(path))!;
	view.live = new LiveText(note, view);
	await until(() => note.answered === true);
	return { view, note };
}
