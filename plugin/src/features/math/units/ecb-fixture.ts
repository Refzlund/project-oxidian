/*
	A day of the European Central Bank's euro reference rates, in the shape of its daily XML
	(`eurofxref-daily.xml`), for tests: they never reach the network. The figures are made up to look like
	real ones; only the shape is the ECB's.
*/

/** The ECB's daily XML for 2026-12-11, cut to a few currencies. */
export const ecbDailyXml = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
	<gesmes:subject>Reference rates</gesmes:subject>
	<gesmes:Sender>
		<gesmes:name>European Central Bank</gesmes:name>
	</gesmes:Sender>
	<Cube>
		<Cube time='2026-12-11'>
			<Cube currency='USD' rate='1.0500'/>
			<Cube currency='JPY' rate='160.00'/>
			<Cube currency='DKK' rate='7.4600'/>
			<Cube currency='GBP' rate='0.84000'/>
			<Cube currency='SEK' rate='11.500'/>
			<Cube currency='NOK' rate='11.800'/>
			<Cube currency='CHF' rate='0.94000'/>
		</Cube>
	</Cube>
</gesmes:Envelope>`
