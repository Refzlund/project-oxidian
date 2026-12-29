---
"@oxidian/server": patch
"@oxidian/metadata": patch
---

The server refuses a request of Oxidian's apps whose data is nested deeper than they ever send it, before it does anything with it. A filter can still have hundreds of groups in one another.
