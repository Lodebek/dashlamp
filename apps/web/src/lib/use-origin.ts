'use client';

import { useEffect, useState } from 'react';

/** This site's own address (scheme and host), or '' until the page is running in the browser. */
export function useOrigin(): string {
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  return origin;
}
