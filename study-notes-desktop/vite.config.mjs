import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { fileURLToPath } from 'node:url'
import csp from './build/personal-csp.cjs'
import { developmentBoundaryPlugin } from './build/dev-boundary.mjs'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))
const protectedFiles = ['**/.env', '**/.env.*', '**/*.{crt,pem,key,p12,pfx,cer,der}', '**/.npmrc', '**/.yarnrc.yml', '**/.git/**', '**/.codex/**', '**/.agents/**', '**/.aws/**', '**/ui-artifacts/**', '**/dist_*/**', '**/electron/**', '**/scripts/**', '**/package-lock.json']
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, projectRoot, 'VITE_')
  const storageMode = process.env.VITE_STORAGE_MODE || env.VITE_STORAGE_MODE || 'local'
  return {
  root: projectRoot,
  publicDir: false,
  optimizeDeps: { entries: ['index.html'] },
  plugins: [developmentBoundaryPlugin(), vue(), csp.personalCspPlugin({ command, storageMode })].filter(Boolean),
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(projectRoot, 'src')
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    open: false,
    allowedHosts: ['localhost'],
    cors: false,
    forwardConsole: false,
    fs: { strict: true, allow: [projectRoot], deny: protectedFiles },
    watch: { ignored: ['**/ui-artifacts/**', '**/dist_*/**'] }
  },
  preview: {
    host: '127.0.0.1', port: 4173, strictPort: true, open: false,
    allowedHosts: ['localhost'], cors: false
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
  }
})
