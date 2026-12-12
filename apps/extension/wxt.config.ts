import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  alias: {
    '@taste-agent/core': resolve(__dirname, '../../packages/core/src/index.ts'),
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'Taste Agent',
    description:
      'Local-first personal taste agent: turn IG, X, Xiaohongshu & Chrome bookmarks into Taste Capsules and MCP prompts.',
    permissions: ['bookmarks', 'tabs', 'activeTab', 'storage', 'sidePanel', 'scripting', 'alarms', 'debugger'],
    host_permissions: ['<all_urls>'],
    action: {
      default_title: 'Open Taste Agent workbench',
    },
  },
});
