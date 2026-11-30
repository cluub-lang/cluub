// Builds the playground's "Team board" example from templates/showcase, so the two never drift apart.
import fs from 'node:fs';
import path from 'node:path';
// The showcase template as one playground file, in a fixed order.
export function showcaseSource(root) {
  const dir = path.join(root, 'templates', 'showcase');
  const order = ['app.clb', 'ui/themes', 'models', 'data', 'services', 'api', 'ui/layouts', 'ui/components', 'ui/pages', 'tests'];
  const parts = [];
  for (const o of order) {
    const p = path.join(dir, o);
    const files = fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f.endsWith('.clb')).sort().map((f) => path.join(p, f)) : [p];
    for (const f of files) parts.push(fs.readFileSync(f, 'utf8').trimEnd());
  }
  return `# A team task board that uses most of Cluub. Sign up on the first screen to see the board.\n# In a real project each declaration lives in its own folder: cluub new my-board --template showcase\n${parts.join('\n\n').replaceAll('{{AppName}}', 'TeamBoard')}\n`;
}
