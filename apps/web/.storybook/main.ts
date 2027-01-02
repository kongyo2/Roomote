import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';

import type { StorybookConfig } from '@storybook/nextjs-vite';

const require = createRequire(import.meta.url);

const storybookDir = dirname(fileURLToPath(import.meta.url));

const mockHistoricalSandboxProvider = join(
  storybookDir,
  'mocks',
  'HistoricalSandboxProvider.tsx',
);

function getAbsolutePath(value: string): string {
  return dirname(require.resolve(join(value, 'package.json')));
}

function mockServerActions() {
  return {
    name: 'storybook-mock-server-actions',
    enforce: 'pre' as const,
    resolveId(_id: string, _importer?: string) {
      return null;
    },
    load(id: string) {
      const cleanId = id.split('?')[0];

      if (cleanId.includes('node_modules')) return;
      if (!cleanId.match(/\.[tj]sx?$/)) return;

      let code: string;

      try {
        code = readFileSync(cleanId, 'utf-8');
      } catch {
        return;
      }

      const trimmed = code.trimStart();
      if (
        !trimmed.startsWith("'use server'") &&
        !trimmed.startsWith('"use server"')
      )
        return;

      const namedExports: string[] = [];
      const declPattern = /export\s+(?:async\s+)?(?:function|const)\s+(\w+)/g;
      let match;
      while ((match = declPattern.exec(code)) !== null) {
        namedExports.push(match[1]);
      }
      const groupPattern = /export\s*\{([^}]+)\}/g;
      while ((match = groupPattern.exec(code)) !== null) {
        const names = match[1].split(',').map((s) => s.trim());
        for (const name of names) {
          const parts = name.split(/\s+as\s+/);
          const exported = (parts[1] || parts[0]).trim();
          if (exported && /^\w+$/.test(exported)) {
            namedExports.push(exported);
          }
        }
      }

      const typeExports: string[] = [];
      const typePattern = /export\s+(?:type|interface)\s+(\w+)[\s<{=]/g;
      while ((match = typePattern.exec(code)) !== null) {
        typeExports.push(match[1]);
      }

      const stubs = namedExports
        .map(
          (name) =>
            `export const ${name} = async (..._args) => { throw new Error('[Storybook] Server action "${name}" is not available in Storybook.'); };`,
        )
        .join('\n');

      const types = typeExports
        .map((name) => `export type ${name} = Record<string, never>;`)
        .join('\n');

      return `${stubs}\n${types}`;
    },
  };
}

const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: [
    getAbsolutePath('@storybook/addon-docs'),
    getAbsolutePath('@storybook/addon-a11y'),
    getAbsolutePath('@storybook/addon-themes'),
  ],
  framework: {
    name: getAbsolutePath('@storybook/nextjs-vite'),
    options: {},
  },
  staticDirs: ['../public'],
  viteFinal: async (config) => {
    config.server = config.server || {};
    config.server.allowedHosts = true;

    config.resolve = config.resolve || {};
    config.plugins = [
      ...(config.plugins || []),
      {
        name: 'storybook-unicorn-magic-node-exports',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === 'unicorn-magic' && importer) {
            return createRequire(importer).resolve(id);
          }
        },
      },
    ];

    const existingAliases = Array.isArray(config.resolve.alias)
      ? config.resolve.alias
      : config.resolve.alias && typeof config.resolve.alias === 'object'
        ? Object.entries(config.resolve.alias).map(([find, replacement]) => ({
            find,
            replacement,
          }))
        : [];
    config.resolve.alias = [
      ...existingAliases,
      {
        find: '@/app/(sandbox)/sandbox/[id]/hooks/HistoricalSandboxProvider',
        replacement: mockHistoricalSandboxProvider,
      },
    ];

    config.plugins = [mockServerActions(), ...(config.plugins || [])];

    return config;
  },
};

export default config;
