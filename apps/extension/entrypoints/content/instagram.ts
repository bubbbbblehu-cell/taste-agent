import { instagramAdapter } from '@/src/harvest/adapters/instagram';
import { registerHarvest } from '@/src/harvest/runner';

export default defineContentScript({
  matches: ['*://*.instagram.com/*'],
  registration: 'runtime',
  main() {
    registerHarvest(instagramAdapter);
  },
});
