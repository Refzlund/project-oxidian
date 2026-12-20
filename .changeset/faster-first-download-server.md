---
"@oxidian/server": minor
"@oxidian/protocol": patch
---

Setting up a new device downloads a vault faster. Attachments come down up to 32 at a time in one request instead of one request each, and note texts come 500 at a time instead of 100, so a vault with thousands of small files needs far fewer round trips. The Windows setup program can also offer a choice per file, not only per folder: when you join, the server lists the files you're allowed to see (up to 20,000; past that you choose by folder as before).
