import { xiaohongshuAdapter } from '@/src/harvest/adapters/xiaohongshu';
import { registerHarvest } from '@/src/harvest/runner';

export default defineContentScript({
  matches: ['*://*.xiaohongshu.com/*'],
  registration: 'runtime',
  main() {
    registerHarvest(xiaohongshuAdapter);
  },
});
