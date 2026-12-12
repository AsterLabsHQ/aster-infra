export default function acceptancePreview() {
  const { API_PROXY_TARGET, ONES_ACCEPTANCE_FIXTURE_COOKIE: cookie,
    ONES_ACCEPTANCE_FIXTURE_CSRF: csrf } = process.env
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(API_PROXY_TARGET ?? '') || !cookie || !csrf) {
    throw new Error('Acceptance preview requires a loopback API and a fixture session')
  }
  return {
    preview: {
      strictPort: true,
      proxy: {
        '/open': {
          target: API_PROXY_TARGET,
          changeOrigin: true,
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
