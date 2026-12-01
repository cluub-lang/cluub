---
name: release
description: Release a new version of Cluub - version bump, changelog, npm publish of cluub and create-cluub, git tag, docs. Use when asked to cut or prepare a release.
---

# Release Cluub

Prepare everything; the publish steps need the maintainer's npm account and explicit approval.

1. Clean `main`, up to date; `npm test` prints "All good"; CI green (`gh run list -R cluub-lang/cluub`).
2. Choose the version (SemVer): fix → patch, feature → minor, breaking language change → major.
3. Update `package.json` and `packages/create-cluub/package.json` (version and its `cluub` dependency range), and the version in `docs/.vitepress/config.mjs` (footer), `docs/faq.md` and `docs/tutorial/index.md` (`git grep` the old version).
4. Move `[Unreleased]` in `docs/changelog.md` under the new version with today's date. Check `docs/reference/roadmap.md`: anything this release finishes leaves the page (or its done part moves to "Works today").
5. Commit `chore(release): vX.Y.Z`, tag `vX.Y.Z` (both signed).
6. Dry run: `npm pack` in both folders, install the tarballs in an empty folder, run `npx create-cluub demo` and `npm test` there.
7. With approval, either:
   - **with provenance (preferred, once npm trusted publishing is set up):** push the commit and tag first (step 8), then run the `Release` workflow (`gh workflow run release.yml -R cluub-lang/cluub -f tag=vX.Y.Z`). It tests, publishes both packages with `--provenance`, and attaches the SBOMs to the GitHub release (create the release before running it); or
   - **by hand:** `npm publish --access public --tag latest` (root, first), then `cd packages/create-cluub && npm publish --tag latest`. npm asks for the maintainer's 2FA, so the maintainer runs these. Then attach the SBOMs: `node scripts/sbom.mjs sbom && gh release upload vX.Y.Z sbom/*.cdx.json`.
   A version can take a minute or two to show on the registry.
8. Then `git push origin main --follow-tags` and `gh release create vX.Y.Z --prerelease` (while in beta) with the changelog section.
9. Rebuild the docs site at once: `gh workflow run pages.yml -R cluub-lang/cluub-lang.github.io` (it also rebuilds every 30 minutes). Check `https://cluub-lang.github.io/build-sha.txt` shows the release commit.
10. Verify: npm `latest` is the new version for both packages, commits and tag show as verified on GitHub, CI is green, and `npm create cluub@latest` installs the new version.

Keep the three in sync: a change to `README.md` or `packages/create-cluub/README.md` only reaches npmjs.com with a new version.
