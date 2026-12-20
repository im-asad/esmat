import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['@prisma/client', 'nodemailer', 'puppeteer-core', '@sparticuz/chromium'],
};

export default nextConfig;
