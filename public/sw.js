// Minimal service worker — its presence (specifically a fetch listener) is
// what makes the site installable as a PWA, which is what the home-screen
// app badge needs. It deliberately intercepts nothing: no caching, so deploys
// and edits are never shadowed by a stale cache.
self.addEventListener('fetch', () => { });
