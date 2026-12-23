---
"@oxidian/server": minor
"@oxidian/protocol": minor
"@oxidian/sync-client": minor
---

AI access: one access for as many chats and computers as you like. A new one has no end unless you choose one; those you have keep theirs. It has no limit on requests, computers or chats: you see how many requests it made today. (Its deletes still stop after 100 in an hour, until that hour has passed or you allow more, and at most 100 lanes can be open.) The server keeps which chat changed which file, as far as that can be known, and which chat opened a lane. Lanes now lie in the folder they change, in "Lanes", so those of all chats are together; what an access may not see in that folder, it doesn't see in its lanes either. The server now always chooses a lane's folder itself: a `folder` sent when opening a lane is ignored, and the answer says where the lane lies. The instruction for agents names Bun first, and Node where there is no Bun.
