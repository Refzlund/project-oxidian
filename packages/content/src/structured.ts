import { extensionOf } from './ext';

/** After a merge, a structured file must still parse; otherwise the merge is treated as a conflict. */
export function checkStructured(path: string, text: string): boolean {
	const ext = extensionOf(path);
	if (ext === 'json' || ext === 'canvas') {
		try {
			JSON.parse(text);
			return true;
		} catch {
			return false;
		}
	}
	return true;
}
