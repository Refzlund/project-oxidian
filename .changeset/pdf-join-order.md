---
"@oxidian/plugin": patch
---

A PDF's annotations past page 50 no longer go missing when another device joins a large companion note's parts back into one note and this device saves before the parts' removal reaches it. A save still waiting when the removal arrives no longer brings back what the join deleted. Known limits: deleted annotations can come back when a device that edited a part offline reconnects after a join; a device that holds the joined note beside its old parts for more than 2 minutes (offline in between) and then saves can still cut the note; and so can a page tool used on such a device while the PDF is closed.
