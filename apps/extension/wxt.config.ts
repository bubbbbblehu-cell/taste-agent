import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Taste Agent',
    description:
      'Local-first personal taste agent: turn IG, X, Xiaohongshu & Chrome bookmarks into Taste Capsules and MCP prompts.',
    permissions: ['bookmarks', 'tabs', 'activeTab', 'storage', 'sidePanel', 'scripting'],
    host_permissions: ['<all_urls>'],
  },
});
