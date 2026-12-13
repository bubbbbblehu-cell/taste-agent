import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  hooks: {
    'entrypoints:found': (wxt, entrypoints) => {
      // Keep the repository's explicit platform entrypoint paths on WXT 0.19.
      for (const platform of ['instagram', 'x', 'xiaohongshu']) {
        entrypoints.push({
          name: `harvest-${platform}`,
          inputPath: resolve(wxt.config.entrypointsDir, 'content', `${platform}.ts`),
          type: 'content-script',
        });
      }
    },
  },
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
    permissions: ['bookmarks', 'tabs', 'activeTab', 'storage', 'sidePanel', 'scripting', 'alarms', 'debugger', 'contextMenus'],
    host_permissions: ['<all_urls>'],
    commands: {
      'quick-capture': {
        suggested_key: { default: 'Ctrl+Shift+S', mac: 'Command+Shift+S' },
        description: '打开 Taste Agent 随手收录',
      },
    },
    action: {
      default_title: '打开 Taste Agent',
    },
  },
});
