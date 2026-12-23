# @oxidian/cli

## 0.1.2

### Patch Changes

- 8daca1c: AI agents: steadier where their work and people's meet.
  
  - What you delete, move or close stays that way on an agent's computer too, also after its program was interrupted.
  - What you write in a file an agent has just made is kept.
  - What an agent deletes soon after it reached its computer, or after somebody moved it there, stays deleted. Before, it could come back for everyone.
  - A file that somebody changed or renamed before the agent's deletion got through still comes back. If it was renamed, it has its new name, and the agent is told so.

## 0.1.1

### Patch Changes

- 8fa5439: AI agents: `oxidian`, the program an agent runs. It lists what is in the vault, downloads only the folders it's asked for, keeps them in step as ordinary files, and says for certain when everything it made is on the server. Logins, half-written files and build output stay out of the vault, and deleting many files at once has to be confirmed. The engine can leave files alone, hold back what may not go up, and keep a folder's files exact.
- Updated dependencies [8fa5439]
  - @oxidian/sync-client@0.1.11
  - @oxidian/protocol@0.1.4
  - @oxidian/paths@0.1.4
  - @oxidian/access@0.1.4
  - @oxidian/content@0.1.4
