// ChatGPT. While a reply is written the page shows a "Stop generating" button (label found December 2026).
// One file per site: to drop a site, delete its file, its line in index.js and its host in manifest.json.
(globalThis.DASHLAMP_SITES ||= {})['chatgpt'] = {
  id: 'chatgpt',
  name: 'ChatGPT',
  hosts: ['chatgpt.com'],
  matches: ['https://chatgpt.com/*'],
  // Words the site puts in a tab's title around the chat's own title.
  brand: 'ChatGPT',
  // Selectors for this site's Stop button beyond the common ones in chat/watch.js.
  stop: '',
};
