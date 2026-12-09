import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

const tlsKeyFile = process.env.SONIC_TLS_KEY_FILE;
const tlsCertificateFile = process.env.SONIC_TLS_CERT_FILE;
const httpsOptions = tlsKeyFile && tlsCertificateFile
  ? { key: fs.readFileSync(tlsKeyFile), cert: fs.readFileSync(tlsCertificateFile) }
  : undefined;

export default defineConfig({
  base: './',
  plugins: [react()],
  preview: httpsOptions ? { host: '0.0.0.0', https: httpsOptions } : {},
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.js'],
    clearMocks: true
  }
});
