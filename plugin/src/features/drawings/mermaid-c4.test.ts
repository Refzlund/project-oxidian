import { describe, expect, test } from 'bun:test'
import { c4ToElements } from './mermaid-c4'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => c4ToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame' && el.type !== 'text')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: BoxElement, b: BoxElement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: BoxElement, inner: BoxElement) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The element box whose name (its bold line) is `name`. */
function element(result: MermaidResult, name: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text?.split('\n')[1] === `**${name}**`)
	if (found.length !== 1) throw new Error(`expected one element named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The frame named `name`. */
function frame(result: MermaidResult, name: string): BoxElement {
	const found = framesOf(result).filter((el) => el.name === name)
	if (found.length !== 1) throw new Error(`expected one frame named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The arrow attached from `from` to `to`, as drawn (its start at `from`). */
function arrow(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linesOf(result).filter((line) => line.start?.id === from.id && line.end?.id === to.id)
	if (found.length !== 1) throw new Error(`expected one arrow from ${from.text} to ${to.text}, found ${found.length}`)
	return found[0]
}

/** No two element boxes (nor the title) overlap. */
function expectNoOverlaps(result: MermaidResult): void {
	const boxes = result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
	for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false)
}

/** Frames first, then shapes and text, then arrows. */
function expectDrawingOrder(result: MermaidResult): void {
	const kinds = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
	expect(kinds).toEqual([...kinds].sort())
}

/** The system context example from Mermaid's C4 page. */
const contextExample = `C4Context
      title System Context diagram for Internet Banking System
      Enterprise_Boundary(b0, "BankBoundary0") {
        Person(customerA, "Banking Customer A", "A customer of the bank, with personal bank accounts.")
        Person(customerB, "Banking Customer B")
        Person_Ext(customerC, "Banking Customer C", "desc")

        Person(customerD, "Banking Customer D", "A customer of the bank, <br/> with personal bank accounts.")

        System(SystemAA, "Internet Banking System", "Allows customers to view information about their bank accounts, and make payments.")

        Enterprise_Boundary(b1, "BankBoundary") {

          SystemDb_Ext(SystemE, "Mainframe Banking System", "Stores all of the core banking information about customers, accounts, transactions, etc.")

          System_Boundary(b2, "BankBoundary2") {
            System(SystemA, "Banking System A")
            System(SystemB, "Banking System B", "A system of the bank, with personal bank accounts. next line.")
          }

          System_Ext(SystemC, "E-mail system", "The internal Microsoft Exchange e-mail system.")
          SystemDb(SystemD, "Banking System D Database", "A system of the bank, with personal bank accounts.")

          Boundary(b3, "BankBoundary3", "boundary") {
            SystemQueue(SystemF, "Banking System F Queue", "A system of the bank.")
            SystemQueue_Ext(SystemG, "Banking System G Queue", "A system of the bank, with personal bank accounts.")
          }
        }
      }

      BiRel(customerA, SystemAA, "Uses")
      BiRel(SystemAA, SystemE, "Uses")
      Rel(SystemAA, SystemC, "Sends e-mails", "SMTP")
      Rel(SystemC, customerA, "Sends e-mails to")

      UpdateElementStyle(customerA, $fontColor="red", $bgColor="grey", $borderColor="red")
      UpdateRelStyle(customerA, SystemAA, $textColor="blue", $lineColor="blue", $offsetX="5")
      UpdateRelStyle(SystemAA, SystemE, $textColor="blue", $lineColor="blue", $offsetY="-10")
      UpdateRelStyle(SystemAA, SystemC, $textColor="blue", $lineColor="blue", $offsetY="-40", $offsetX="-50")
      UpdateRelStyle(SystemC, customerA, $textColor="red", $lineColor="red", $offsetX="-50", $offsetY="20")

      UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")`

describe('C4 system context (the docs’ example)', () => {
	const result = convert(contextExample)

	test('boundaries become nested frames named with their type, outer first', () => {
		expect(framesOf(result).map((el) => el.name)).toEqual(['BankBoundary0 (ENTERPRISE)', 'BankBoundary (ENTERPRISE)', 'BankBoundary2 (SYSTEM)', 'BankBoundary3 (boundary)'])
		const outer = frame(result, 'BankBoundary0 (ENTERPRISE)')
		const bank = frame(result, 'BankBoundary (ENTERPRISE)')
		expect(encloses(outer, bank)).toBe(true)
		expect(encloses(bank, frame(result, 'BankBoundary2 (SYSTEM)'))).toBe(true)
		expect(encloses(frame(result, 'BankBoundary2 (SYSTEM)'), element(result, 'Banking System A'))).toBe(true)
		expect(encloses(frame(result, 'BankBoundary3 (boundary)'), element(result, 'Banking System G Queue'))).toBe(true)
		expect(encloses(outer, element(result, 'Banking Customer A'))).toBe(true)
		expect(encloses(bank, element(result, 'Banking Customer A'))).toBe(false)
	})

	test('each element’s text reads as Mermaid’s: «kind», the bold name, the description wrapped', () => {
		expect(shapesOf(result)).toHaveLength(12)
		expect(element(result, 'Banking Customer A').text).toBe('«person»\n**Banking Customer A**\nA customer of the bank,\nwith personal bank\naccounts.')
		expect(element(result, 'Banking Customer B').text).toBe('«person»\n**Banking Customer B**')
		expect(element(result, 'Banking Customer C').text).toBe('«external person»\n**Banking Customer C**\ndesc')
		// `<br/>` is a line break of its own.
		expect(element(result, 'Banking Customer D').text).toBe('«person»\n**Banking Customer D**\nA customer of the bank,\nwith personal bank\naccounts.')
		expect(element(result, 'Mainframe Banking System').text?.split('\n')[0]).toBe('«external system db»')
		expect(element(result, 'Banking System F Queue').text?.split('\n')[0]).toBe('«system queue»')
	})

	test('people are rounded; external elements are greyer', () => {
		expect(element(result, 'Banking Customer A').radius).toBe(12)
		expect(element(result, 'Internet Banking System').radius).toBeUndefined()
		expect(element(result, 'Banking Customer A')).toMatchObject({ fill: '#08427b', textColor: '#ffffff' })
		expect(element(result, 'Banking Customer C').fill).toBe('#686868')
		expect(element(result, 'Internet Banking System').fill).toBe('#1168bd')
		expect(element(result, 'E-mail system').fill).toBe('#999999')
	})

	test('relationships are attached arrows with their label and [technology]; BiRel has two heads', () => {
		const customer = element(result, 'Banking Customer A')
		const banking = element(result, 'Internet Banking System')
		const uses = arrow(result, customer, banking)
		expect(uses.text).toBe('Uses')
		expect([uses.startHead, uses.endHead]).toEqual(['arrow', 'arrow'])
		const mail = arrow(result, banking, element(result, 'E-mail system'))
		expect(mail.text).toBe('Sends e-mails\n\\[SMTP\\]')
		expect(mail.startHead).toBeUndefined()
		expect(mail.endHead).toBe('arrow')
		expect(linesOf(result)).toHaveLength(4)
	})

	test('the title is a bold text box above the diagram', () => {
		const title = result.elements.find((el) => el.type === 'text')!
		expect(title.text).toBe('**System Context diagram for Internet Banking System**')
		expect(title.y).toBe(0)
		for (const el of [...framesOf(result), ...shapesOf(result)]) expect(el.y).toBeGreaterThanOrEqual(title.y + title.h)
	})

	test('frames, then shapes, then arrows; nothing overlaps', () => {
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('style and layout statements are left out with warnings', () => {
		expect(result.warnings).toEqual([
			'Databases and queues were drawn as rectangles; the «…» line in each says which it is.',
			'Style changes (UpdateElementStyle, UpdateRelStyle) were left out: the shapes keep C4’s colours.',
			'Layout settings (UpdateLayoutConfig) were left out: the layout places the shapes itself.'
		])
	})
})

describe('C4 container, component and dynamic diagrams', () => {
	test('the docs’ container example: technology in brackets, Rel_Back points back at its source', () => {
		const result = convert(`C4Container
    title Container diagram for Internet Banking System

    System_Ext(email_system, "E-Mail System", "The internal Microsoft Exchange system", $tags="v1.0")
    Person(customer, Customer, "A customer of the bank, with personal bank accounts", $tags="v1.0")

    Container_Boundary(c1, "Internet Banking") {
        Container(spa, "Single-Page App", "JavaScript, Angular", "Provides all the Internet banking functionality to customers via their web browser")
        Container_Ext(mobile_app, "Mobile App", "C#, Xamarin", "Provides a limited subset of the Internet banking functionality to customers via their mobile device")
        Container(web_app, "Web Application", "Java, Spring MVC", "Delivers the static content and the Internet banking SPA")
        ContainerDb(database, "Database", "SQL Database", "Stores user registration information, hashed auth credentials, access logs, etc.")
        ContainerDb_Ext(backend_api, "API Application", "Java, Docker Container", "Provides Internet banking functionality via API")

    }

    System_Ext(banking_system, "Mainframe Banking System", "Stores all of the core banking information about customers, accounts, transactions, etc.")

    Rel(customer, web_app, "Uses", "HTTPS")
    UpdateRelStyle(customer, web_app, $offsetY="60", $offsetX="90")
    Rel(customer, spa, "Uses", "HTTPS")
    Rel(customer, mobile_app, "Uses")
    Rel(web_app, spa, "Delivers")
    Rel(spa, backend_api, "Uses", "async, JSON/HTTPS")
    Rel(mobile_app, backend_api, "Uses", "async, JSON/HTTPS")
    Rel_Back(database, backend_api, "Reads from and writes to", "sync, JDBC")
    Rel(email_system, customer, "Sends e-mails to")
    Rel(backend_api, email_system, "Sends e-mails using", "sync, SMTP")
    Rel(backend_api, banking_system, "Uses", "sync/async, XML/HTTPS")`)
		expect(framesOf(result).map((el) => el.name)).toEqual(['Internet Banking (CONTAINER)'])
		expect(element(result, 'Single-Page App').text).toBe(
			'«container»\n**Single-Page App**\n\\[JavaScript, Angular\\]\nProvides all the Internet\nbanking functionality to\ncustomers via their web\nbrowser'
		)
		expect(element(result, 'Mobile App').text?.split('\n').slice(0, 3)).toEqual(['«external container»', '**Mobile App**', '\\[C\\#, Xamarin\\]'])
		// An unquoted label is read as written.
		expect(element(result, 'Customer').text?.split('\n')[0]).toBe('«person»')

		const database = element(result, 'Database')
		const api = element(result, 'API Application')
		const back = arrow(result, database, api)
		expect(back.startHead).toBe('arrow')
		expect(back.endHead).toBeUndefined()
		expect(back.text).toBe('Reads from and writes\nto\n\\[sync, JDBC\\]')
		expect(linesOf(result)).toHaveLength(10)
		expect(result.warnings).toContain('Sprites, tags and links were left out.')
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('the docs’ dynamic example numbers its relationships in the order written', () => {
		const result = convert(`C4Dynamic
    title Dynamic diagram for Internet Banking System - API Application

    ContainerDb(c4, "Database", "Relational Database Schema", "Stores user registration information, hashed authentication credentials, access logs, etc.")
    Container(c1, "Single-Page Application", "JavaScript and Angular", "Provides all of the Internet banking functionality to customers via their web browser.")
    Container_Boundary(b, "API Application") {
      Component(c3, "Security Component", "Spring Bean", "Provides functionality Related to signing in, changing passwords, etc.")
      Component(c2, "Sign In Controller", "Spring MVC Rest Controller", "Allows users to sign in to the Internet Banking System.")
    }
    Rel(c1, c2, "Submits credentials to", "JSON/HTTPS")
    Rel(c2, c3, "Calls isAuthenticated() on")
    Rel(c3, c4, "select * from users where username = ?", "JDBC")

    UpdateRelStyle(c1, c2, $textColor="red", $offsetY="-40")`)
		const [spa, signIn, security, database] = ['Single-Page Application', 'Sign In Controller', 'Security Component', 'Database'].map((name) => element(result, name))
		expect(arrow(result, spa, signIn).text).toBe('1: Submits credentials to\n\\[JSON/HTTPS\\]')
		expect(arrow(result, signIn, security).text).toBe('2: Calls\nisAuthenticated() on')
		expect(arrow(result, security, database).text).toBe('3: select \\* from users\nwhere username \\= ?\n\\[JDBC\\]')
		// The flow runs top to bottom in the order the relationships go.
		expect(spa.y).toBeLessThan(signIn.y)
		expect(signIn.y).toBeLessThan(security.y)
		expect(security.y).toBeLessThan(database.y)
		// Components take Mermaid's light blue, with dark text to stay readable.
		expect(signIn).toMatchObject({ fill: '#85bbf0', textColor: '#000000' })
	})

	test('RelIndex drops its index; a relationship to a boundary goes to its first element; one to nothing is left out', () => {
		const result = convert(`C4Component
    Container(spa, "SPA")
    Container_Boundary(api, "API Application") {
        Component(sign, "Sign In Controller")
        Component(accounts, "Accounts Controller")
    }
    RelIndex(1, spa, sign, "Uses")
    Rel(spa, api, "Calls")
    Rel(spa, nowhere, "Lost")`)
		const spa = element(result, 'SPA')
		const sign = element(result, 'Sign In Controller')
		expect(linesOf(result).map((line) => line.text)).toEqual(['Uses', 'Calls'])
		for (const line of linesOf(result)) expect([line.start?.id, line.end?.id]).toEqual([spa.id, sign.id])
		expect(result.warnings).toEqual([
			'Relationships to or from a boundary were attached to its first element, since frames don’t hold arrows.',
			'A relationship with “nowhere”, which isn’t an element of the diagram, was left out.'
		])
	})
})

describe('C4 deployment diagrams', () => {
	const result = convert(`C4Deployment
    title Deployment Diagram for Internet Banking System - Live

    Deployment_Node(mob, "Customer's mobile device", "Apple IOS or Android"){
        Container(mobile, "Mobile App", "Xamarin", "Provides a limited subset of the Internet Banking functionality to customers via their mobile device.")
    }

    Deployment_Node(comp, "Customer's computer", "Microsoft Windows or Apple macOS"){
        Deployment_Node(browser, "Web Browser", "Google Chrome, Mozilla Firefox,<br/> Apple Safari or Microsoft Edge"){
            Container(spa, "Single Page Application", "JavaScript and Angular", "Provides all of the Internet Banking functionality to customers via their web browser.")
        }
    }

    Deployment_Node(plc, "Big Bank plc", "Big Bank plc data center"){
        Deployment_Node(dn, "bigbank-api*** x8", "Ubuntu 16.04 LTS"){
            Deployment_Node(apache, "Apache Tomcat", "Apache Tomcat 8.x"){
                Container(api, "API Application", "Java and Spring MVC", "Provides Internet Banking functionality via a JSON/HTTPS API.")
            }
        }
        Deployment_Node(bb2, "bigbank-web*** x4", "Ubuntu 16.04 LTS"){
            Deployment_Node(apache2, "Apache Tomcat", "Apache Tomcat 8.x"){
                Container(web, "Web Application", "Java and Spring MVC", "Delivers the static content and the Internet Banking single page application.")
            }
        }
        Deployment_Node(bigbankdb01, "bigbank-db01", "Ubuntu 16.04 LTS"){
            Deployment_Node(oracle, "Oracle - Primary", "Oracle 12c"){
                ContainerDb(db, "Database", "Relational Database Schema", "Stores user registration information, hashed authentication credentials, access logs, etc.")
            }
        }
        Deployment_Node(bigbankdb02, "bigbank-db02", "Ubuntu 16.04 LTS") {
            Deployment_Node(oracle2, "Oracle - Secondary", "Oracle 12c") {
                ContainerDb(db2, "Database 2", "Relational Database Schema", "Stores user registration information, hashed authentication credentials, access logs, etc.")
            }
        }
    }

    Rel(mobile, api, "Makes API calls to", "json/HTTPS")
    Rel(spa, api, "Makes API calls to", "json/HTTPS")
    Rel_U(web, spa, "Delivers to the customer's web browser")
    Rel(api, db, "Reads from and writes to", "JDBC")
    Rel(api, db2, "Reads from and writes to", "JDBC")
    Rel_R(db, db2, "Replicates data to")`)

	test('deployment nodes nest as frames named with their type, written as is', () => {
		expect(framesOf(result)).toHaveLength(12)
		expect(encloses(frame(result, 'Big Bank plc (Big Bank plc data center)'), frame(result, 'bigbank-api*** x8 (Ubuntu 16.04 LTS)'))).toBe(true)
		expect(encloses(frame(result, 'Web Browser (Google Chrome, Mozilla Firefox, Apple Safari or Microsoft Edge)'), element(result, 'Single Page Application'))).toBe(true)
		expect(encloses(frame(result, 'Oracle - Secondary (Oracle 12c)'), element(result, 'Database 2'))).toBe(true)
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('Rel_U puts the target above, pointing at it; Rel_R puts the target beside, on one row', () => {
		const web = element(result, 'Web Application')
		const spa = element(result, 'Single Page Application')
		expect(spa.y + spa.h).toBeLessThan(web.y)
		// Laid out from the target down, so the head is at the start.
		const delivers = arrow(result, spa, web)
		expect([delivers.startHead, delivers.endHead]).toEqual(['arrow', undefined])
		const db = element(result, 'Database')
		const db2 = element(result, 'Database 2')
		expect(db.y).toBe(db2.y)
		expect(arrow(result, db, db2).endHead).toBe('arrow')
	})
})

describe('C4 details', () => {
	test('a boundary’s { may come on the next line; } and an element may share a line', () => {
		const result = convert(`C4Context
    System_Boundary(sys, "Shop")
    {
        System(web, "Web")
    }
    Person(user, "User")
    Rel(user, web, "Buys from")`)
		expect(encloses(frame(result, 'Shop (SYSTEM)'), element(result, 'Web'))).toBe(true)
		expect(encloses(frame(result, 'Shop (SYSTEM)'), element(result, 'User'))).toBe(false)
		expect(result.warnings).toEqual([])
	})

	test('named arguments fill their slots; a Markdown string stays Markdown (not bolded again); names are shown as written', () => {
		const result = convert(`C4Container
    Container(api, $label="API", $techn="Go", $descr="Serves *everything*")
    Container(cli, "\`**CLI**\`", "Rust")`)
		expect(element(result, 'API').text).toBe('«container»\n**API**\n\\[Go\\]\nServes \\*everything\\*')
		expect(shapesOf(result).map((el) => el.text)).toContain('«container»\n**CLI**\n\\[Rust\\]')
	})

	test('direction LR lays the diagram out left to right', () => {
		const result = convert(`C4Context
    direction LR
    Person(user, "User")
    System(app, "App")
    Rel(user, app, "Uses")`)
		const user = element(result, 'User')
		const app = element(result, 'App')
		expect(user.x + user.w).toBeLessThan(app.x)
		expect(result.elements.some((el) => el.type === 'text')).toBe(false)
	})

	test('an alias written again changes the first element rather than adding one', () => {
		const result = convert(`C4Context
    System(app, "App")
    System(app, "App v2", "Now with more")`)
		expect(shapesOf(result).map((el) => el.text)).toEqual(['«system»\n**App v2**\nNow with more'])
	})

	test('lines it can’t read are skipped with a warning', () => {
		const result = convert(`C4Context
    Person(user, "User")
    Lay_R(user, user)
    Whatever(x)
    this is not C4`)
		expect(result.warnings).toEqual([
			'Layout hints (Lay_U, Lay_D, Lay_L, Lay_R) were left out: the layout places the shapes itself.',
			'A line that couldn’t be read was skipped: "Whatever(x)".',
			'A line that couldn’t be read was skipped: "this is not C4".'
		])
	})

	test('code with nothing to draw, or that isn’t C4, is refused', () => {
		expect(() => convert('C4Context\n  title Empty')).toThrow('This C4 diagram has no people, systems, containers or components to draw.')
		expect(() => convert('C4Context\n  Boundary(b, "Empty") {\n  }')).toThrow(MermaidError)
		expect(() => convert('C4Landscape\n  Person(a, "A")')).toThrow(MermaidError)
	})

	test('everything is placed from `at`', () => {
		const result = convert('C4Context\n  title T\n  Person(a, "A")', { x: 100, y: 50 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(100)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(50)
	})
})
