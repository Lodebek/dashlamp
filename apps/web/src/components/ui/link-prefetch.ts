import { createContext } from 'react';

/**
 * Whether the app's own links may load their target ahead of a tap. Left undefined (the normal
 * behaviour) everywhere but the public demo, whose rows point at signed-in pages that nobody there
 * will visit: loading them would only cost requests.
 */
export const LinkPrefetch = createContext<boolean | undefined>(undefined);
