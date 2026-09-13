import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Workspace packages ship TypeScript source, not build output — one schema
  // of truth for types, no build step to keep in sync.
  transpilePackages: [
    '@argaman/api-client',
    '@argaman/business-rules',
    '@argaman/client-core',
    '@argaman/shared-types',
    '@argaman/shared-validation',
  ],
  typescript: {
    ignoreBuildErrors: false,
  },
  poweredByHeader: false,
  experimental: {
    /*
     * The expense import posts a spreadsheet to a server action, which
     * forwards it to the object store with the short-lived URL the API
     * issued. That keeps the upload credential on the server, and it means
     * the workbook travels through this limit rather than around it. Five
     * megabytes is far more than a month of expense rows and far less than
     * anything worth streaming.
     */
    serverActions: { bodySizeLimit: '5mb' },
  },
};

export default nextConfig;
