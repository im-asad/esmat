import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['@prisma/client', 'nodemailer', 'puppeteer-core', '@sparticuz/chromium'],
  outputFileTracingIncludes: {
    '/api/cron/enqueue': ['./node_modules/@sparticuz/chromium/bin/**'],
  },
};

export default nextConfig;
