// What a browser and the web do around a program that has no server of its own: links that leave it, and pictures and
// files that a server would send. Used by the window beside an example and by the playground.
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#56B4E9"/><circle cx="250" cy="48" r="22" fill="#E69F00"/><path d="M0 180l90-90 60 60 50-40 120 70z" fill="#009E73"/></svg>')}`;

// getFiles(): the running program's uploaded files. A picture that isn't one of them gets a stand-in.
export function standInPictures(doc, getFiles) {
  doc.addEventListener('error', async (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG' || img.dataset.demo) return;
    img.dataset.demo = 'stand-in';
    const id = (img.getAttribute('src') || '').match(/\/_cluub\/files\/([^?/]+)/)?.[1], f = id && await getFiles()?.get(id);
    img.src = f ? URL.createObjectURL(new Blob([f.bytes], { type: f.meta.type })) : PICTURE;
  }, true);
}

// An address outside the program's pages: a sign-in route goes to the (made-up) provider and back, the rest is only
// named. app(): what startDemo gave; start(address): open the program there; here(): where it is; say(text): a note.
export function leaving({ app, start, here, say }) {
  return async (to) => {
    const path = String(to), own = /^\/(?!\/)/.test(path);
    if (own) {
      try {
        const next = await app().signIn(path.split('?')[0]);
        if (next) {
          const there = app().hasPage(next);
          start(there ? next : here());
          say(`The provider said yes: a made-up person signed in.${there ? '' : ` In a real app, ${next} opens now.`}`);
          return;
        }
      } catch (e) { say(e.message); return; }
    }
    say(own ? `This opens ${path}, which is not part of this example.` : `In a real app, this opens ${path}`);
  };
}

// Links in `doc` that the program leaves to the browser.
export function catchLinks(doc, visit) {
  doc.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    const to = a.getAttribute('href');
    if (to.startsWith('#')) { e.preventDefault(); if (to.length > 1) doc.getElementById(to.slice(1))?.scrollIntoView(); return; }
    if (e.defaultPrevented) return; // the program went to one of its own pages
    e.preventDefault();
    visit(to);
  });
  doc.addEventListener('submit', (e) => e.preventDefault());
}
