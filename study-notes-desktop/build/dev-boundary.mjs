import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { isFileLoadingAllowed, normalizePath } from 'vite'

const within = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) }
export function developmentBoundaryPlugin() {
  return {
    name: 'personal-development-file-boundary',
    apply: 'serve',
    async configureServer(server) {
      const root = path.resolve(server.config.root), canonicalRoot = await realpath(root)
      server.middlewares.use(async (request, response, next) => {
        const refuse = status => { response.statusCode = status; response.setHeader('Content-Type', 'text/plain; charset=utf-8'); response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff'); response.end('Development resource is not available.') }
        try {
          const raw = request.url || '/'
          if (!raw.startsWith('/')) return refuse(400)
          const resource = decodeURIComponent(raw.split(/[?#]/, 1)[0]).replace(/\\/g, '/')
          if (resource.includes('\0') || /%[a-f0-9]{2}/i.test(resource) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(resource)) return refuse(400)
          if (resource === '/__open-in-editor' || resource.startsWith('/__open-in-editor/')) return refuse(403)
          // These are Vite's virtual IDs, not filesystem permission grants.
          if (resource.startsWith('/@vite/')) return next()
          if (resource.startsWith('/@id/')) {
            const id = resource.slice('/@id/'.length)
            if (path.isAbsolute(id) || /^[a-z][a-z0-9+.-]*:/i.test(id)) return refuse(403)
            return next()
          }
          let candidate
          if (resource.startsWith('/@fs/')) {
            const id = resource.slice('/@fs/'.length)
            if (!path.isAbsolute(id)) return refuse(400)
            candidate = path.resolve(id)
          } else candidate = path.resolve(root, '.' + resource)
          if (!within(root, candidate) || !isFileLoadingAllowed(server.config, normalizePath(candidate))) return refuse(403)
          let canonical
          try { canonical = await realpath(candidate) } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return next(); return refuse(403) }
          if (!within(canonicalRoot, canonical) || !isFileLoadingAllowed(server.config, normalizePath(canonical))) return refuse(403)
          next()
        } catch { refuse(400) }
      })
    }
  }
}
