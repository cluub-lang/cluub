#!/usr/bin/env node
// A CycloneDX 1.5 SBOM for each published package: the package, every file npm publishes (with its
// SHA-256), and its dependencies (none at runtime for @cluub-lang/cluub; create-cluub depends only on it).
// Node built-ins only. Usage: node scripts/sbom.mjs [out-dir]  (default: sbom/)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const purl = (name, version) => `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;

// The files `npm pack` would publish, from npm itself, so the SBOM matches the tarball.
export function packedFiles(dir) {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out)[0].files.map((f) => f.path).sort();
}

export function sbom(dir, { files = packedFiles(dir), now = new Date() } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const ref = purl(pkg.name, pkg.version);
  const deps = Object.entries(pkg.dependencies || {});
  const depRefs = deps.map(([name, range]) => {
    // A dependency inside this repository (create-cluub -> @cluub-lang/cluub) is released with the same version.
    const local = name === '@cluub-lang/cluub' ? JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version : range.replace(/^[\^~]/, '');
    return { name, version: local, ref: purl(name, local) };
  });
  return {
    bomFormat: 'CycloneDX', specVersion: '1.5', version: 1,
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    metadata: {
      timestamp: now.toISOString(),
      tools: { components: [{ type: 'application', name: 'cluub scripts/sbom.mjs', version: pkg.version }] },
      component: {
        type: 'library', 'bom-ref': ref, name: pkg.name, version: pkg.version, purl: ref, description: pkg.description,
        licenses: [{ license: { id: pkg.license } }],
        externalReferences: [{ type: 'vcs', url: 'https://github.com/cluub-lang/cluub' }, { type: 'website', url: pkg.homepage }],
      },
    },
    components: [
      ...files.map((f) => ({
        type: 'file', 'bom-ref': `${ref}#${f}`, name: f,
        hashes: [{ alg: 'SHA-256', content: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex') }],
      })),
      ...depRefs.map((d) => ({ type: 'library', 'bom-ref': d.ref, name: d.name, version: d.version, purl: d.ref, licenses: [{ license: { id: 'MIT' } }] })),
    ],
    dependencies: [{ ref, dependsOn: depRefs.map((d) => d.ref) }, ...depRefs.map((d) => ({ ref: d.ref, dependsOn: [] }))],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || path.join(ROOT, 'sbom'));
  fs.mkdirSync(out, { recursive: true });
  for (const dir of [ROOT, path.join(ROOT, 'packages', 'create-cluub')]) {
    const doc = sbom(dir);
    const file = path.join(out, `${doc.metadata.component.name.replace('@', '').replace('/', '-')}-${doc.metadata.component.version}.cdx.json`);
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    console.log(`Wrote ${path.relative(process.cwd(), file)} (${doc.components.length} components)`);
  }
}
