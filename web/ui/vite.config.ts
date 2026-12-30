import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// dev: VITE_API=http://10.1.1.1:8088 npm run dev  (proxies /api to the router)
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    proxy: { '/api': { target: process.env.VITE_API || 'http://10.1.1.1:8088', changeOrigin: true } },
  },
})
