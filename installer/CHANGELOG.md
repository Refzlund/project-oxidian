# @oxidian/installer

## 0.2.0

### Minor Changes

- d696201: Setup's "What this device keeps" step now lists the vault's files under their folders, not only its folders, and each file can be kept on this computer, kept on demand or not kept, as a folder can. Someone adding a computer of their own is asked the same. A vault with more than 20,000 files, or a server that doesn't list files yet, shows folders only, as before. Downloading the vault before Obsidian opens is also much faster: notes come 500 at a time and are written several at once, and small attachments come many to a request.
