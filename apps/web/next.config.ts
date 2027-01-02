import type { NextConfig } from 'next';
import { withSentryConfig } from '@sentry/nextjs';

import {
  getAllowedDevOrigins,
  getWebBundledEnvFilePaths,
  resolveAppEnv,
} from './src/lib/server/env';

const appEnv = resolveAppEnv(process.env, 'production');
const webEnvFiles = getWebBundledEnvFilePaths(appEnv);
const sentryRelease =
  process.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
  process.env.GITHUB_SHA?.trim() ||
  process.env.VERCEL_DEPLOYMENT_ID?.trim() ||
  process.env.RELEASE_VERSION?.trim() ||
  undefined;
const canUploadSentrySourceMaps =
  Boolean(process.env.SENTRY_AUTH_TOKEN?.trim()) && Boolean(sentryRelease);

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_SENTRY_RELEASE: sentryRelease ?? '',
  },
  serverExternalPackages: [
    'pino',
    'pino-pretty',
    'bullmq',
    'ioredis',
    'postgres',
    'zod',
  ],
  outputFileTracingIncludes: {
    '/*': [...webEnvFiles, '../docs/**/*.mdx'],
  },
  experimental: {
    turbopackFileSystemCacheForDev: false,
    serverActions: {
      bodySizeLimit: '20mb',
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'avatars.slack-edge.com',
      },
      {
        protocol: 'https',
        hostname: 'secure.gravatar.com',
      },
      {
        protocol: 'https',
        hostname: 'graph.microsoft.com',
      },
    ],
  },
  devIndicators: false,
  allowedDevOrigins: getAllowedDevOrigins(process.env.PREVIEW_DOMAINS),
  async redirects() {
    return [
      {
        source: '/docs',
        destination: 'https://docs.roomote.dev',
        permanent: true,
      },
      {
        source: '/docs/:path*',
        destination: 'https://docs.roomote.dev/:path*',
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/cloud-agents/icons/:path*',
        headers: [
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
          {
            key: 'Access-Control-Allow-Methods',
            value: 'GET, OPTIONS',
          },
          {
            key: 'Access-Control-Allow-Headers',
            value: 'Content-Type',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        source: '/automation-icons/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: 'roomote',
  project: 'roomote',

  silent: !process.env.CI,

  widenClientFileUpload: true,
  useRunAfterProductionCompileHook: canUploadSentrySourceMaps,
  sourcemaps: {
    disable: !canUploadSentrySourceMaps,
  },
  release: {
    create: canUploadSentrySourceMaps,
    name: sentryRelease,
  },

  tunnelRoute: '/monitoring',

  webpack: {
    automaticVercelMonitors: true,

    treeshake: {
      removeDebugLogging: true,
    },
  },

  telemetry: false,
});
