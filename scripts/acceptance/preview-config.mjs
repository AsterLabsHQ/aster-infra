import configure from '../../frontend/vite.config.ts'

export default function acceptancePreview(config) {
  const base = configure(config)
  const { API_PROXY_TARGET, ONES_ACCEPTANCE_FIXTURE_COOKIE: cookie,
    ONES_ACCEPTANCE_FIXTURE_CSRF: csrf } = process.env
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(API_PROXY_TARGET ?? '') || !cookie || !csrf) {
    throw new Error('Acceptance preview requires a loopback API and a fixture session')
  }
  return {
    ...base,
    preview: {
      ...base.preview,
      proxy: {
        '/open': {
          target: API_PROXY_TARGET,
          configure(proxy) {
            proxy.on('proxyReq', (upstream, request) => {
              if (request.headers.authorization || request.headers.cookie) return
              upstream.setHeader('Cookie', cookie)
              if (!request.headers['x-csrf-token']) upstream.setHeader('X-CSRF-Token', csrf)
            })
          },
        },
      },
    },
  }
}
