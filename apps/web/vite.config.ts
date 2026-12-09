import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { cestaPwa } from './pwa.js'

export default defineConfig({
  plugins: [react(), cestaPwa()],
  publicDir: fileURLToPath(new URL('../../fixtures/public', import.meta.url)),
  server: { port: 5173, strictPort: true },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/u,
              priority: 20,
            },
            {
              name: 'lucide-vendor',
              test: /node_modules[\\/]lucide-react[\\/]/u,
              priority: 15,
            },
            {
              name: 'workspace-core',
              test: /packages[\\/](?:domain|export|geospatial|i18n)[\\/]dist[\\/]/u,
              priority: 10,
            },
          ],
        },
      },
    },
  },
})
