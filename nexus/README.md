# Gryt source updates for Nexus OS

The `nos-party-chat` branch follows published stable releases from Gryt. [Current source pins](upstream.json)

The sync reads the upstream release tag, resolves the corresponding Git commit, and uses that tree’s exact client commit. It merges Gryt into isolated copies of the Nexus forks, keeping the embedded view and Nexus OS appearance changes. The update advances the integration branches after the locked dependency build, TypeScript check, and embedded dark and light browser checks pass.

Set `NEXUS_GRYT_COREPACK` to the path of the Corepack JavaScript entry point and `NEXUS_GRYT_CHROMIUM` to a Chromium executable. Run from a machine with Node, Git, and an authenticated GitHub CLI that can write to both Project Nexus Gryt forks.

1. Run `node nexus/sync-upstream.mts <working-directory> --check` to compare the current pin with the latest stable release.
2. Run `node nexus/sync-upstream.mts <working-directory> --stage-only` to build and check a candidate in the working directory.
3. Run `node nexus/sync-upstream.mts <working-directory>` to publish a verified source update. The verified candidate has a `verified.json` receipt. A merge conflict or failed check stops the update and leaves the candidate available for review.

The build installs the locked package versions from the npm registry and verifies their recorded integrity. A retry reuses an intact prepared candidate when it still matches the upstream release and both fork branches.

Deploy Party Chat through the configured Nexus OS client host after testing the matching signaling and media services. [Client hosting guide](https://github.com/ProjectNexusHQ/gryt-client/blob/nos-party-chat/NEXUS-PARTY-CHAT.md) · [Gryt upstream releases](https://github.com/Gryt-chat/gryt/releases)
