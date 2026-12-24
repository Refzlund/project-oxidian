---
"@oxidian/server": patch
---

Large vaults with many changes a day: what earlier versions held is no longer cleared at a thousand pieces a day, but a little at a time until everything that is due is gone. Which plan a Cloudflare server is on can't be asked. So as long as a vault hasn't written more than 200,000 rows on a day of the last two weeks, it gets one round a day, at whatever hour that is due. That round lets go of old versions for up to half of the rows of a free day, or 60% of the vault's busiest day if that is more, and deletes up to a thousand pieces. Anything beyond it takes only what the free plan has left late in the day, so a vault that writes 65,000 to 200,000 rows every day stays at a thousand pieces. Content that is sent again while it is being deleted is always kept.
