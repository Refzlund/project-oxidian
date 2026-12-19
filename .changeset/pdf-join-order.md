---
"@oxidian/plugin": patch
---

A PDF's annotations past page 50 no longer go missing when another device joins a large companion note's parts back into one note and this device saves before the parts' removal reaches it. A save still waiting when the removal arrives no longer brings back what the join deleted, and an edit made in a part just before the join reaches this device survives it while the PDF is open. A page tool now refuses, before changing the PDF, while such a join is half here ("this PDF’s notes are still being joined on this device; try again once sync is done"). Known limits: deleted annotations can come back when a device that edited a part offline reconnects after a join, or when a device holds the joined note beside its old parts for more than 2 minutes (offline in between) and then saves; and an annotation edited on both sides before a join can end up different on the two devices.
