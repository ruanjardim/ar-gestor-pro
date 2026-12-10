import { useSyncExternalStore } from 'react';

const mobileMediaQuery = '(max-width: 767px)';

function observeMobile(callback: () => void) {
  const media = window.matchMedia(mobileMediaQuery);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

export function useIsMobile() {
  return useSyncExternalStore(observeMobile, () => window.matchMedia(mobileMediaQuery).matches, () => false);
}
