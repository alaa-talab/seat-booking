import { join } from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone', // a small image with only the files the server needs
  outputFileTracingRoot: join(__dirname, '..'),
  poweredByHeader: false,
};

export default config;
