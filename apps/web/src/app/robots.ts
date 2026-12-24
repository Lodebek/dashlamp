import type { MetadataRoute } from 'next';

/** The public pages may be read; the signed-in app and the API may not. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/', disallow: ['/app$', '/app/', '/api/'] } };
}
