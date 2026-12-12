import { xAdapter } from '@/src/harvest/adapters/x';
import { registerHarvest } from '@/src/harvest/runner';

export default defineContentScript({
  matches: ['*://x.com/*', '*://*.x.com/*', '*://twitter.com/*', '*://*.twitter.com/*'],
  registration: 'runtime',
  main() {
    registerHarvest(xAdapter);
  },
});
