import type { MetadataRoute } from 'next';
import { BRAND } from '@/lib/brand';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/app',
    name: BRAND.name,
    short_name: BRAND.name,
    description: BRAND.description,
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0e1013',
    // The dark page surface, not the brand blue: Android paints its status and navigation bars with this colour,
    // and a dark bar under a light page is far less jarring than a light bar under a dark page.
    // (Each theme's own colour is set by the theme-color meta tags in the layout.)
    theme_color: '#0e1013',
    categories: ['developer', 'productivity'],
    // Press and hold the app's icon for this.
    shortcuts: [{ name: 'New session', url: '/app/new', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] }],
    // "Share" elsewhere on the device, then this app: New session opens with the text in the box. The
    // service worker answers this on the device, and nothing is sent until "Sign and start".
    share_target: { action: '/app/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url' } },
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  };
}
