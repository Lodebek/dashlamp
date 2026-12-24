// Meta AI. While a reply is written the page shows "Stop generation" (test id composer-stop-button, found December 2026).
// One file per site: to drop a site, delete its file, its line in index.js and its host in manifest.json.
(globalThis.DASHLAMP_SITES ||= {})['meta-ai'] = {
  id: 'meta-ai',
  name: 'Meta AI',
  hosts: ['www.meta.ai'],
  matches: ['https://www.meta.ai/*'],
  // Words the site puts in a tab's title around the chat's own title.
  brand: 'Meta AI',
  // Selectors for this site's Stop button beyond the common ones in chat/watch.js.
  stop: '',
};
