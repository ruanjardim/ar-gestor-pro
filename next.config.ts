import type { NextConfig } from 'next';
import { readReleaseInfo } from './scripts/release-info.mjs';
import { documentAssetPath } from './lib/finance-document-assets.mjs';

const release = readReleaseInfo();

const securityHeaders = [
  { key: 'Cache-Control', value: 'no-store' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  deploymentId: release.build,
  env: { NEXT_PUBLIC_AR_RELEASE: JSON.stringify(release) },
  outputFileTracingIncludes: {
    '/api/automation/billing-push': ['./scripts/run-billing-push.mjs'],
  },
  async headers() {
    return [
      { source: '/(.*)', headers: securityHeaders },
      { source: documentAssetPath + '/:asset*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
    ];
  },
  async rewrites() {
    return [{ source: '/document-tools/v1/:asset*', destination: documentAssetPath + '/:asset*' }];
  },
};

export default nextConfig;
