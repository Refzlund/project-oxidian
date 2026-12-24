---
"@oxidian/server": patch
---

The daily clean-up no longer stops at a thousand pieces a day. What it clears is what it always cleared: versions replaced more than 30 days ago, and pieces of files that no version uses and nobody has asked for in a day. Where many files change every day, more pieces were left over than went. Now the clean-up goes on in small rounds until nothing is due, within a limit: on Cloudflare's free plan, one vault's clean-up takes at most about two thirds of the rows a server may write in a day. What doesn't fit goes on the next days, so an earlier version may be there a little longer than 30 days, never shorter. Which plan a server is on can't be asked: a vault that itself writes between about 65,000 and 200,000 rows every day stays at a thousand pieces a day. Content that is sent again while it is being deleted is always kept.
