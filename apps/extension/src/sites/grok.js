// Grok. While a reply is written the page shows a "Stop" button (label found December 2026).
// One file per site: to drop a site, delete its file, its line in index.js and its host in manifest.json.
(globalThis.DASHLAMP_SITES ||= {})['grok'] = {
  id: 'grok',
  name: 'Grok',
  hosts: ['grok.com'],
  matches: ['https://grok.com/*'],
  // Words the site puts in a tab's title around the chat's own title.
  brand: 'Grok',
  // Selectors for this site's Stop button beyond the common ones in chat/watch.js.
  stop: '',
};
