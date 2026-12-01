# Security policy

## Supported versions

Cluub is a prototype (0.x). Security fixes are made on the latest release on `main`.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting: **Security → Report a vulnerability** on https://github.com/cluub-lang/cluub/security/advisories/new.

Include the affected version, a minimal `.clb` program or steps to reproduce, and the impact. We aim to acknowledge within 3 working days and to agree on a fix and disclosure timeline with you.

## Scope notes

Cluub never ships or proxies AI keys; keys are the user's own (`cluub ai set`, or end-user keys with `aiKeys "user"`). See https://cluub-lang.github.io/guide/security for what is and isn't protected, and https://cluub-lang.github.io/guide/threat-model for the threat model.

## Verifying a release

Releases published by the `Release` workflow carry npm provenance: `npm audit signatures` checks it, and npmjs.com shows where each version was built. Each GitHub release has a CycloneDX SBOM per package (`node scripts/sbom.mjs` makes the same files locally). Commits and tags are signed.
