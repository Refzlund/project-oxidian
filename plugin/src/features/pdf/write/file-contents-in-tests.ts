/*
	What a whole file holds, page or not, used or not: for tests that prove something LEFT the file
	(a deleted page's words, a redacted photo), which a reader's view of the pages can't show.
*/

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, type PDFObject } from '@cantoo/pdf-lib'
import { isString, parseContent } from './content'
import { decodeStream, latin1 } from './streams'

/**
 * Every string any content stream in the file shows (Tj/TJ/'/" operands, hex or literal).
 * (pdf-lib writes shown text as hex, so a plain search of the decoded streams would find nothing.)
 */
export async function allShownText(bytes: Uint8Array): Promise<string> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	const shown: string[] = []
	for (const [, object] of doc.context.enumerateIndirectObjects()) {
		if (!(object instanceof PDFRawStream)) continue
		const decoded = decodeStream(object)
		if (!decoded) continue
		for (const { op, operands } of parseContent(decoded)) {
			if (op !== 'Tj' && op !== 'TJ' && op !== "'" && op !== '"') continue
			const strings = op === 'TJ' && Array.isArray(operands[0]) ? operands[0] : operands
			for (const operand of strings) if (isString(operand)) shown.push(latin1(operand.bytes))
		}
	}
	return shown.join('\n')
}

/** Every string in the file's dictionaries and arrays (alternative text, IDs, titles), decoded. */
export async function allStrings(bytes: Uint8Array): Promise<string> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	const found: string[] = []
	const visit = (object: PDFObject) => {
		if (object instanceof PDFString || object instanceof PDFHexString) found.push(object.decodeText())
		else if (object instanceof PDFArray) for (const item of object.asArray()) visit(item)
		else if (object instanceof PDFStream) visit(object.dict)
		else if (object instanceof PDFDict) for (const [, value] of object.entries()) visit(value)
	}
	for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object)
	return found.join('\n')
}

/** Every image XObject in the file, as `[width, height]`. */
export async function imagesIn(bytes: Uint8Array): Promise<[number, number][]> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	const size = (dict: PDFDict, key: string) => dict.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber() ?? 0
	return [...doc.context.enumerateIndirectObjects()].flatMap(([, object]) =>
		object instanceof PDFStream && object.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Image' ? [[size(object.dict, 'Width'), size(object.dict, 'Height')] as [number, number]] : []
	)
}

/** How many `/Type /Page` dictionaries the file holds, in the page tree or not. */
export async function pageObjectsIn(bytes: Uint8Array): Promise<number> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	return [...doc.context.enumerateIndirectObjects()].filter(([, object]) => object instanceof PDFDict && object.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText() === 'Page').length
}
