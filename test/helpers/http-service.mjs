import { once } from 'node:events'
import { createLocalService } from '../../lib/service.mjs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'page')

/** Start an isolated local HTTP service instance on an ephemeral port with a fake host. */
export async function startTestService(appLike, t) {
  const svc = createLocalService({
    getApp: async () => appLike,
    isReady: () => Boolean(appLike),
    pageDir: PAGE_DIR,
    defaultPort: 0,
  })
  svc.listen(0)
  if (!svc.server.listening) await once(svc.server, 'listening')
  t.after(() => svc.close())
  const base = `http://127.0.0.1:${svc.server.address().port}`
  const html = await (await fetch(base + '/')).text()
  const token = (html.match(/window\.__FC_TOKEN__ = "([0-9a-f]+)"/) || [])[1] || ''
  return { base, token, server: svc.server, html, svc }
}

export function makeFakeApp(overrides = {}) {
  const calls = []
  return {
    calls,
    loaded: true,
    state: { settings: { autoStart: true }, activeProfileId: 'p1', providerRoutes: {} },
    settings() { return { autoStart: true, mode: 'rule', ...this.state.settings } },
    readCoreInfo() { return null },
    async status(includeLogs = true) {
      calls.push(['status', includeLogs])
      return { running: true, ready: true, mode: 'rule', ...(includeLogs ? { logs: ['line1'] } : {}) }
    },
    async dispatch(action) {
      calls.push(['dispatch', action])
      if (action === 'profiles.list') return { activeId: 'p1', profiles: [] }
      if (action === 'proxies.list') return { running: true, groups: [] }
      if (action === 'providerRoutes.list') return { providers: [], routes: {} }
      return null
    },
    async handleRpc(payload) {
      calls.push(['handleRpc', payload])
      return { ok: true, value: { echo: payload.action, name: payload.name ?? null } }
    },
    ...overrides,
  }
}

export async function rpc(base, token, action, args = {}, origin = 'null') {
  const res = await fetch(base + '/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-FC-Token': token } : {}), ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ action, args }),
  })
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) }
}
