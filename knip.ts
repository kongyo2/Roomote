import type { KnipConfig } from 'knip';

const config: KnipConfig = {
  workspaces: {
    '.': {
      project: ['scripts/**/*.ts'],
    },

    'apps/api': {
      project: ['src/**/*.ts'],
      ignoreDependencies: ['dompurify'],
    },
    'apps/bullmq': {
      project: ['src/**/*.ts'],
    },
    'apps/controller': {
      entry: [],
      project: ['src/**/*.ts'],
      ignoreDependencies: ['form-data'],
    },
    'apps/dev': {
      project: ['src/**/*.ts'],
      ignore: ['src/services/worker-release.ts'],
      ignoreBinaries: ['pm2', 'ngrok', 'tar'],
    },
    'apps/docs': {
      entry: [],
      project: [],
      ignoreBinaries: ['mint'],
    },
    'apps/e2e': {
      entry: ['src/run-direct-suite.ts', 'src/suites/**/*.ts'],
      project: ['src/**/*.ts'],
    },
    'apps/preview-proxy': {
      project: ['src/**/*.ts'],
    },
    'apps/web': {
      entry: [
        'src/app/**/{page,layout,loading,error,not-found,default,template,route,middleware}.{ts,tsx}',
        'next.config.*',
        'postcss.config.*',
        '.storybook/**/*.{ts,tsx}',
        'src/**/*.stories.{ts,tsx}',
      ],
      project: ['src/**/*.{ts,tsx}'],
      ignoreDependencies: ['webpack'],
    },
    'apps/worker': {
      entry: ['scripts/**/*.ts'],
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      ignoreBinaries: [
        'rg',
        'mysqladmin',
        'pg_isready',
        'ps',
        'python',
        'fc-cache',
        'dpkg-query',
      ],
    },

    'packages/auth': {
      project: ['src/**/*.ts'],
    },
    'packages/cloud-agents': {
      project: ['src/**/*.ts'],
      ignore: ['src/server/workflows/skills/standard/feature-demo/**'],
      ignoreBinaries: [],
    },
    'packages/communication': {
      project: ['src/**/*.ts'],
    },
    'packages/compute-providers': {
      project: ['src/**/*.ts'],
    },
    'packages/config-eslint': {
      project: ['**/*.js'],
    },
    'packages/config-typescript': {
      ignoreDependencies: ['next'],
    },
    'packages/db': {
      project: ['src/**/*.ts'],
      drizzle: false,
    },
    'packages/env': {
      project: ['src/**/*.ts'],
    },
    'packages/feature-flags': {
      project: ['src/**/*.ts'],
    },
    'packages/github': {
      project: ['src/**/*.ts'],
      ignoreBinaries: ['gh'],
    },
    'packages/linear': {
      project: ['src/**/*.ts'],
    },
    'packages/redis': {
      project: ['src/**/*.ts'],
    },
    'packages/sdk': {
      project: ['src/**/*.ts'],
    },
    'packages/slack': {
      project: ['src/**/*.ts'],
    },
    'packages/telemetry': {
      project: ['src/**/*.ts'],
    },
    'packages/types': {
      project: ['src/**/*.ts'],
    },
  },

  ignoreDependencies: [
    'tailwindcss',
    'tw-animate-css',
  ],
};

export default config;
