/**
 * Deepy 余额：第三方模型供应商的余额代理（独立小进程）。
 *
 * 浏览器端拿不到 API Key，也不能直接跨域请求各家余额接口，
 * 所以由这个本机小进程读取 DSH 配置里的供应商地址和 Key，代为查询。
 *
 * 监听 127.0.0.1:18769：
 *   GET /ping
 *   GET /balance?provider=biaodian
 *
 * 也支持手动启动：node balance-helper.cjs
 */
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PORT = 18769
const HOST = '127.0.0.1'

const dshRoot = () => path.join(os.homedir(), '.dsh')

/** 读当前 profile 的 cordis.patch.yml，取出 llm-pi-ai 里配置的 providers（id → apiKeyEnv / baseURL）。 */
function readProviders() {
  const profile = process.env.DSH_PROFILE || 'desktop'
  const file = path.join(dshRoot(), 'profiles', profile, 'cordis.patch.yml')
  const providers = {}
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return providers
  }
  let inPi = false
  let inProviders = false
  let current = null
  for (const line of text.split(/\r?\n/)) {
    if (/^- id:\s*llm-pi-ai\s*$/.test(line)) { inPi = true; inProviders = false; current = null; continue }
    if (/^- id:\s*/.test(line)) { inPi = false; inProviders = false; current = null; continue }
    if (!inPi) continue
    if (/^\s+providers:\s*$/.test(line)) { inProviders = true; continue }
    if (!inProviders) continue
    if (/^\s+\S/.test(line) && !/^\s{8,}/.test(line) && /:\s*$/.test(line)) {
      // 缩进 4~7 个空格的「xxx:」是一个 provider 名
      const m = line.match(/^(\s+)([A-Za-z0-9_.-]+):\s*$/)
      if (m) { current = m[2]; providers[current] = { id: current }; continue }
    }
    if (!current) continue
    const kv = line.match(/^\s+(apiKeyEnv|baseURL|api):\s*(.+?)\s*$/)
    if (kv) providers[current][kv[1]] = kv[2].replace(/^["']|["']$/g, '')
  }
  return providers
}

/** 取 API Key：先看进程环境变量，再看 .credentials.yaml 的 refs。 */
function readKey(name) {
  if (!name) return ''
  if (process.env[name]) return process.env[name]
  try {
    const text = fs.readFileSync(path.join(dshRoot(), '.credentials.yaml'), 'utf8')
    const idx = text.lastIndexOf('refs:')
    if (idx >= 0) {
      const part = text.slice(idx)
      const m = part.match(new RegExp('(?:^|\\n)\\s+' + name + ':\\s*(.+?)\\s*$', 'm'))
      if (m) return m[1].trim().replace(/^["']|["']$/g, '')
    }
  } catch {
    // 读不到就当没有
  }
  return ''
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error('http ' + response.status)
  return await response.json()
}

function rootOf(baseURL) {
  return String(baseURL || '').replace(/\/+$/, '').replace(/\/v1$/i, '')
}

/** Sub2API 网关：GET {root}/v1/usage，带 Bearer key，返回 balance / remaining / unit。 */
async function querySub2Api(root, key) {
  const data = await fetchJson(root + '/v1/usage', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
  })
  const raw = data && (data.remaining ?? data.balance)
  const balance = Number(raw)
  if (!Number.isFinite(balance)) throw new Error('sub2api: no balance field')
  return {
    balance,
    currency: String(data.unit || 'USD').toUpperCase(),
    planName: typeof data.planName === 'string' ? data.planName : undefined,
  }
}

/** new-api / one-api 风格：billing/subscription 减去 billing/usage。 */
async function queryBilling(baseURL, key) {
  const headers = { Authorization: 'Bearer ' + key, Accept: 'application/json' }
  const sub = await fetchJson(baseURL + '/dashboard/billing/subscription', { headers })
  const hard = Number(sub && (sub.hard_limit_usd ?? sub.system_hard_limit_usd ?? sub.hard_limit))
  if (!Number.isFinite(hard)) throw new Error('billing: no quota field')
  const today = new Date()
  const start = new Date(today.getTime() - 90 * 24 * 3600 * 1000)
  const fmt = (d) => d.toISOString().slice(0, 10)
  let used = 0
  try {
    const usage = await fetchJson(baseURL + '/dashboard/billing/usage?start_date=' + fmt(start) + '&end_date=' + fmt(today), { headers })
    const cents = Number(usage && (usage.total_usage ?? 0))
    if (Number.isFinite(cents)) used = cents / 100
  } catch {
    used = 0
  }
  return { balance: Math.max(0, hard - used), currency: 'USD' }
}

/** DeepSeek 官方 API Key：GET https://api.deepseek.com/user/balance。 */
async function queryDeepSeek(root, key) {
  const data = await fetchJson(root + '/user/balance', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
  })
  const infos = Array.isArray(data && data.balance_infos) ? data.balance_infos : []
  const first = infos.find((x) => x && Number.isFinite(Number(x.total_balance))) || infos[0]
  if (!first) throw new Error('deepseek: no balance_infos')
  return { balance: Number(first.total_balance), currency: String(first.currency || 'CNY').toUpperCase() }
}

async function balanceFor(provider) {
  const providers = readProviders()
  const conf = providers[provider]
  if (!conf) throw new Error('unknown provider: ' + provider)
  if (!conf.baseURL) throw new Error('provider has no baseURL: ' + provider)
  const key = readKey(conf.apiKeyEnv)
  if (!key) throw new Error('no API key for provider: ' + provider)
  const baseURL = String(conf.baseURL).replace(/\/+$/, '')
  const root = rootOf(baseURL)
  const errors = []
  try {
    return { ...(await querySub2Api(root, key)), kind: 'sub2api' }
  } catch (error) {
    errors.push(String(error && error.message ? error.message : error))
  }
  if (/api\.deepseek\.com$/i.test(new URL(baseURL).hostname) || /deepseek/i.test(provider)) {
    try {
      return { ...(await queryDeepSeek(root, key)), kind: 'deepseek' }
    } catch (error) {
      errors.push(String(error && error.message ? error.message : error))
    }
  }
  try {
    return { ...(await queryBilling(baseURL, key)), kind: 'billing' }
  } catch (error) {
    errors.push(String(error && error.message ? error.message : error))
  }
  throw new Error(errors.join('; '))
}

function send(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'cache-control': 'no-store',
    'content-length': body.length,
  })
  response.end(body)
}

const server = http.createServer(async (request, response) => {
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
    })
    response.end()
    return
  }
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  if (request.method === 'GET' && url.pathname === '/ping') {
    send(response, 200, { ok: true, app: 'deepy-balance-helper' })
    return
  }
  if (request.method === 'GET' && url.pathname === '/balance') {
    const provider = url.searchParams.get('provider') || ''
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(provider)) {
      send(response, 400, { ok: false, error: 'invalid-provider' })
      return
    }
    try {
      const result = await balanceFor(provider)
      send(response, 200, { ok: true, provider, ...result })
    } catch (error) {
      send(response, 200, { ok: false, provider, error: String(error && error.message ? error.message : error) })
    }
    return
  }
  send(response, 404, { ok: false, error: 'not-found' })
})

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') process.exit(0)
  process.exit(1)
})
server.listen(PORT, HOST)
