import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Workspace packages ship TypeScript source, not build output — one schema
  // of truth for types, no build step to keep in sync.
  transpilePackages: [
    '@argaman/api-client',
    '@argaman/business-rules',
    '@argaman/shared-types',
    '@argaman/shared-validation',
  ],
  typescript: {
    ignoreBuildErrors: false,
  },
  poweredByHeader: false,
};

export default nextConfig;
