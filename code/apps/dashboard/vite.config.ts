import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Same origin for the page, the API and the indexer: no CORS, and the SIWE domain is the page host.
const API = process.env.DASHBOARD_API_URL ?? 'http://localhost:3000'
const INDEXER = process.env.DASHBOARD_INDEXER_URL ?? 'http://127.0.0.1:3100'
const proxy = {
  '/api': { target: API, rewrite: (p: string) => p.replace(/^\/api/, '') },
  '/indexer': { target: INDEXER, rewrite: (p: string) => p.replace(/^\/indexer/, '') },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  envDir: '../..',
  envPrefix: ['VITE_', 'EXPO_PUBLIC_'],
  server: { port: 5173, strictPort: true, proxy },
  preview: { port: 4173, strictPort: true, proxy },
})
