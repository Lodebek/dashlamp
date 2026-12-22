import type { NextConfig } from 'next';

/**
 * DEV ONLY: where the API dev server (packages/server, `npm run dev -w @dashlamp/server`) listens.
 * The browser calls same-origin /api/v1/... and /dev/... and Next proxies them there, so the
 * sign-in cookie and every API call stay on one origin. The hosted app mounts the API itself.
 */
const API_ORIGIN = process.env.DASHLAMP_API_ORIGIN ?? 'http://localhost:3211';

/**
 * The Turbopack root is detected from the workspace lockfile at the repository root,
 * which lets this app import shared types from packages/core.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // Public by design: the hosted backend's address and its publishable key, which browser code
  // needs to sign in (src/lib/backend.ts). The platform sets both for every build and deployment;
  // in local development they are empty and the dev sign-in is used.
  env: {
    AMPLIFY_BACKEND_URL: process.env.AMPLIFY_BACKEND_URL ?? '',
    AMPLIFY_BACKEND_PUBLISHABLE_KEY: process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? '',
  },
  // The API (src/app/api) uses the Postgres driver, which must stay a plain Node module.
  serverExternalPackages: ['pg'],
  async rewrites() {
    if (process.env.NODE_ENV === 'production') return [];
    return [
      { source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` },
      { source: '/dev/:path*', destination: `${API_ORIGIN}/dev/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // SAMEORIGIN so /styleguide can frame the app's own screens; no other site can.
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      {
        // Pages only (not /api, not /_next assets, not files with an extension). The browser must
        // not keep a copy of a page at all: with "ask each time" (max-age=0) it still showed its
        // kept copy on Back without asking, and that copy loaded the old app (December 19 trial).
        // The page itself is small; the scripts it names stay cached for a year under their own
        // content-hashed names.
        source: '/((?!api/|_next/|.*\\..*).*)',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
      {
        // The notifications worker (public/sw.js). Never kept: an old copy would keep handling
        // notifications after an update. The page also registers it with updateViaCache 'none'.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-store, max-age=0' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
    ];
  },
};

export default nextConfig;
