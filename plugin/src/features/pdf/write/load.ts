/*
	──────────────────────────────
	    Opening a PDF to write it
	──────────────────────────────
	The one door into the writing layer: loads pdf-lib on first use, opens a PDF with or without its
	password, and answers the questions every tool asks before it writes (is it signed, does it hold XFA
	or form fields, how is it encrypted).

	→ KEY: this is the only module in `write/` that is safe to import from code that runs when Oxidian
	  starts. pdf-lib is reached through `import()` only, so the build (one file, `codeSplitting: false`)
	  evaluates it only when a tool first runs (with the rest of `write/`: 663 KB minified). Every other
	  `write/` module imports pdf-lib directly, so the plugin must reach them through `import()` too (as
	  `maths-editor/index.ts` does for MathLive). `load.test.ts` fails if a static pdf-lib import lands here.
	→ GOTCHA: pdf-lib writes an encrypted file's copy WITHOUT encryption unless told otherwise, which
	  would silently strip a password and sync an open file everywhere. So `openForWrite` always reports
	  the encryption it found, and `encrypt.ts` `reencryptLike` puts it back.
*/

import type { PDFArray, PDFDict, PDFDocument, PDFObject } from '@cantoo/pdf-lib'

/** pdf-lib's module. */
export type PdfLib = typeof import('@cantoo/pdf-lib')

let loading: Promise<PdfLib> | undefined
let loaded: PdfLib | undefined

/**
 * pdf-lib, imported (and evaluated) on the first call and shared afterwards.
 *
 * @returns the module, ready to use
 */
export function pdfLib(): Promise<PdfLib> {
	loading ??= import('@cantoo/pdf-lib').then((lib) => (loaded = lib))
	return loading
}

/** pdf-lib once a document exists: any function given a `PDFDocument` can rely on it being loaded. */
function lib(): PdfLib {
	if (!loaded) throw new Error('pdf-lib is not loaded yet: open the document with openForWrite or pdfLib() first')
	return loaded
}

/** The ciphers a PDF can be encrypted with, by the names pdf-lib's `encrypt` takes. */
export type Cipher = 'AES-256' | 'AES-128' | 'RC4-128' | 'RC4-40'

/** What a PDF allows someone who opened it with the open password (not the owner password). */
export interface Permissions {
	/** `false`, low-resolution only, or full printing. */
	printing: false | 'lowResolution' | 'highResolution'
	modifying: boolean
	copying: boolean
	annotating: boolean
	fillingForms: boolean
	contentAccessibility: boolean
	documentAssembly: boolean
}

/** How a PDF is encrypted, read from its `/Encrypt` dictionary (readable without any password). */
export interface EncryptionInfo {
	encrypted: boolean
	/** The cipher, or `unknown` for a security handler other than the standard one (certificates, DRM). */
	cipher?: Cipher | 'unknown'
	/** The permission limits that apply when opened with the open password. */
	permissions?: Permissions
}

/** Thrown when a PDF needs a password that wasn't given, or the given one is wrong. */
export class PasswordError extends Error {
	/** `needed` when no password was given, `wrong` when it didn't open the file. */
	constructor(readonly reason: 'needed' | 'wrong') {
		super(reason === 'needed' ? 'This PDF needs a password' : 'The password is wrong')
		this.name = 'PasswordError'
	}
}

/** A PDF opened for writing. */
export interface OpenedPdf {
	doc: PDFDocument
	/** How the original is encrypted; the copy must be encrypted again to keep it (`reencryptLike`). */
	encryption: EncryptionInfo
}

/**
 * The full permission set encoded in a standard security handler's `/P` (ISO 32000-2, table 22).
 *
 * @param p - the `/P` value: a signed 32-bit integer whose bits grant each permission
 */
export function permissionsFromP(p: number): Permissions {
	const bit = (n: number) => (p & (1 << (n - 1))) !== 0
	return {
		printing: bit(3) ? (bit(12) ? 'highResolution' : 'lowResolution') : false,
		modifying: bit(4),
		copying: bit(5),
		annotating: bit(6),
		fillingForms: bit(9),
		contentAccessibility: bit(10),
		documentAssembly: bit(11)
	}
}

/** Every permission granted: what a file has once its permission limits are lost. */
export const allPermissions: Permissions = {
	printing: 'highResolution',
	modifying: true,
	copying: true,
	annotating: true,
	fillingForms: true,
	contentAccessibility: true,
	documentAssembly: true
}

/**
 * Reads the cipher of a standard security handler from its `/Encrypt` values.
 *
 * @param v - `/V`, the algorithm version
 * @param length - `/Length` in bits (RC4 key length for V 2)
 * @param cfm - the default crypt filter's `/CFM` for V 4 and 5 (`AESV2`, `AESV3`, `V2`)
 */
export function cipherOf(filter: string | undefined, v: number, length: number | undefined, cfm: string | undefined): Cipher | 'unknown' {
	if (filter !== 'Standard') return 'unknown'
	if (v === 5) return 'AES-256'
	if (v === 4) return cfm === 'AESV2' ? 'AES-128' : cfm === 'V2' ? 'RC4-128' : 'unknown'
	if (v === 1) return 'RC4-40'
	if (v === 2) return (length ?? 40) > 40 ? 'RC4-128' : 'RC4-40'
	return 'unknown'
}

/** Reads the encryption of a document loaded with `ignoreEncryption` (its `/Encrypt` is still there). */
function encryptionOf(doc: PDFDocument): EncryptionInfo {
	const { PDFDict, PDFName, PDFNumber } = lib()
	const dict = doc.context.lookupMaybe(doc.context.trailerInfo.Encrypt, PDFDict)
	if (!dict) return { encrypted: false }
	const number = (d: PDFDict, key: string) => d.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber()
	const name = (d: PDFDict | undefined, key: string) => d?.lookupMaybe(PDFName.of(key), PDFName)?.decodeText()
	const stmf = name(dict, 'StmF') ?? 'StdCF'
	const filters = dict.lookupMaybe(PDFName.of('CF'), PDFDict)
	const cfm = name(filters?.lookupMaybe(PDFName.of(stmf), PDFDict), 'CFM')
	const p = number(dict, 'P')
	return {
		encrypted: true,
		cipher: cipherOf(name(dict, 'Filter'), number(dict, 'V') ?? 0, number(dict, 'Length'), cfm),
		permissions: p === undefined ? undefined : permissionsFromP(p)
	}
}

/**
 * How a PDF is encrypted, without opening it: the `/Encrypt` dictionary is readable with no password.
 *
 * @param bytes - the PDF; not changed
 */
export async function readEncryption(bytes: Uint8Array): Promise<EncryptionInfo> {
	const { PDFDocument } = await pdfLib()
	const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
	return encryptionOf(doc)
}

/**
 * Opens a PDF for writing, decrypting it when it is encrypted. The document's metadata is left as it
 * is (pdf-lib would otherwise stamp its producer and dates into every file a tool touches).
 *
 * @param bytes - the PDF; pdf-lib copies what it keeps, so the caller's bytes stay as they are
 * @param password - the open password, or the owner password; an encrypted PDF with an empty open
 *   password opens without one
 * @throws {PasswordError} when the PDF is encrypted and the password is missing or wrong
 * @example const { doc, encryption } = await openForWrite(bytes, 'secret')
 */
export async function openForWrite(bytes: Uint8Array, password?: string): Promise<OpenedPdf> {
	const { PDFDocument } = await pdfLib()
	const shell = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, preserveXFA: true })
	const encryption = encryptionOf(shell)
	if (!encryption.encrypted) return { doc: shell, encryption }
	let doc: PDFDocument
	try {
		// An empty password is the empty open password: pdf-lib tries it when given '' (not undefined).
		doc = await PDFDocument.load(bytes, { password: password ?? '', updateMetadata: false, preserveXFA: true })
	} catch (error) {
		if (error instanceof Error && /NEEDS PASSWORD|Password incorrect/.test(error.message)) throw new PasswordError(password ? 'wrong' : 'needed')
		throw error
	}
	dropStaleEncryption(doc, shell.context.trailerInfo.Encrypt)
	return { doc, encryption }
}

/**
 * Removes what a decrypted document still carries of the original's file structure: the old `/Encrypt`
 * dictionary, the old cross-reference stream (which names that dictionary as its trailer's) and the old
 * object streams, whose objects pdf-lib has already unpacked.
 *
 * → GOTCHA: a @cantoo/pdf-lib 2.11.1 defect (draft issue: `.claude/pdf-lib-issue-draft.md`). When an
 *   encrypted PDF whose trailer is a cross-reference STREAM (saved with object streams: most modern
 *   files) is loaded with its password, the `/Type /ObjStm` streams stay in the document as ordinary
 *   objects, the `/Type /XRef` stream stays as an unparsed (`PDFInvalidObject`) one, and so does the
 *   `/Encrypt` dictionary. pdf-lib writes them into every
 *   copy; readers ignore them, but pdf-lib reading that copy takes the old cross-reference stream's
 *   `/Encrypt` as the trailer's and calls the copy encrypted, so the next tool on it fails. A load
 *   without encryption drops these streams itself. Remove this once the library is fixed
 *   (`encrypt.test.ts` covers it).
 *
 * @param encryptRef - the original trailer's `/Encrypt` entry, read before decrypting
 */
function dropStaleEncryption(doc: PDFDocument, encryptRef: PDFObject | undefined) {
	const { PDFDict, PDFInvalidObject, PDFName, PDFRef, PDFStream } = lib()
	if (encryptRef instanceof PDFRef) doc.context.delete(encryptRef)
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
		const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
		const type = dict?.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
		if (type === 'XRef' || type === 'ObjStm') doc.context.delete(ref)
		// The old cross-reference stream fails to parse once pdf-lib tries to decrypt it, and is kept raw.
		if (object instanceof PDFInvalidObject) {
			const raw = new Uint8Array(object.sizeInBytes())
			object.copyBytesInto(raw, 0)
			if (/\/Type\s*\/XRef\b/.test(new TextDecoder('latin1').decode(raw))) doc.context.delete(ref)
		}
	}
}

/**
 * Whether `candidate` is the PDF's owner (permissions) password. A PDF has two passwords, so one that
 * opens the file and isn't the open password is the owner password.
 *
 * @param openPassword - the open password the file is known to have
 * @returns false for a wrong password, and for the open password itself: when both passwords are the same
 *   the permission limits never applied, so nothing is lost by not keeping them
 */
export async function isOwnerPassword(bytes: Uint8Array, candidate: string, openPassword: string): Promise<boolean> {
	if (candidate === openPassword) return false
	try {
		await openForWrite(bytes, candidate)
		return true
	} catch (error) {
		if (error instanceof PasswordError) return false
		throw error
	}
}

/** Walks a form-field tree (`/Fields` and every `/Kids`), calling `visit` with each field dictionary. */
function eachField(doc: PDFDocument, visit: (field: PDFDict) => void) {
	const { PDFArray, PDFDict, PDFName } = lib()
	const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
	const seen = new Set<PDFObject>()
	const walk = (fields: PDFArray | undefined) => {
		for (const item of fields?.asArray() ?? []) {
			const field = doc.context.lookupMaybe(item, PDFDict)
			if (!field || seen.has(field)) continue
			seen.add(field)
			visit(field)
			walk(field.lookupMaybe(PDFName.of('Kids'), PDFArray))
		}
	}
	walk(acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray))
	// Widgets on pages that the field tree forgot still count: readers check those too.
	for (const page of doc.getPages()) {
		for (const item of page.node.Annots()?.asArray() ?? []) {
			const annotation = doc.context.lookupMaybe(item, PDFDict)
			if (annotation && !seen.has(annotation) && annotation.get(PDFName.of('FT'))) {
				seen.add(annotation)
				visit(annotation)
			}
		}
	}
}

/** The value of an inheritable field entry: on the field or on any of its parents. */
function inherited(field: PDFDict, key: string): PDFObject | undefined {
	const { PDFDict, PDFName } = lib()
	let at: PDFDict | undefined = field
	for (let depth = 0; at && depth < 32; depth++) {
		const value = at.get(PDFName.of(key))
		if (value) return value
		at = at.lookupMaybe(PDFName.of('Parent'), PDFDict)
	}
	return undefined
}

/**
 * Whether the PDF is digitally signed: a signature field holding a signature (`/V`), or a certification
 * or usage-rights signature in the catalog's `/Perms`. Any rewrite breaks a signature, so a signed PDF is
 * never changed in place.
 */
export function isSigned(doc: PDFDocument): boolean {
	const { PDFDict, PDFName } = lib()
	if (doc.catalog.lookupMaybe(PDFName.of('Perms'), PDFDict)?.keys().length) return true
	let signed = false
	eachField(doc, (field) => {
		const type = inherited(field, 'FT')
		if (type === PDFName.of('Sig') && field.get(PDFName.of('V'))) signed = true
	})
	return signed
}

/** Whether the PDF carries an XFA form (`/AcroForm /XFA`). Such a PDF is never rewritten in place. */
export function hasXfa(doc: PDFDocument): boolean {
	const { PDFDict, PDFName } = lib()
	const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
	return !!acroForm?.get(PDFName.of('XFA'))
}

/** Whether the PDF has form fields (AcroForm fields, or field widgets on its pages). */
export function hasForms(doc: PDFDocument): boolean {
	let any = false
	eachField(doc, () => (any = true))
	return any
}
