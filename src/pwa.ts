/**
 * Registers the service worker that makes the game installable and playable offline (vite.config.ts, VitePWA). Only the
 * production build has one; the dev server and tests skip this. A new version is fetched in the background and takes
 * over the next time the game is opened, never in the middle of a run.
 */
export const registerServiceWorker = async (): Promise<void> => {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const { registerSW } = await import('virtual:pwa-register');
    registerSW({
      immediate: true,
      onRegisterError: (error) => console.warn('Offline support is not available:', error),
    });
  } catch (error) {
    console.warn('Offline support is not available:', error);
  }
};
