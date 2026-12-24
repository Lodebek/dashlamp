// Gemini. While a reply is written the page shows a "Stop response" button (label found December 2026).
// One file per site: to drop a site, delete its file, its line in index.js and its host in manifest.json.
(globalThis.DASHLAMP_SITES ||= {})['gemini'] = {
  id: 'gemini',
  name: 'Gemini',
  hosts: ['gemini.google.com'],
  matches: ['https://gemini.google.com/*'],
  // Words the site puts in a tab's title around the chat's own title.
  brand: 'Google Gemini|Gemini',
  // Selectors for this site's Stop button beyond the common ones in chat/watch.js.
  stop: 'button.send-button.stop',
};
