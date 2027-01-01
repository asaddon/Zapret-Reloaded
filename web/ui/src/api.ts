// API client for Zapret-Reloaded. Every non-GET request carries X-ZR (CSRF guard).

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers: { 'X-ZR': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  let data: any = null
  try {
    data = await res.json()
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('zr-logout'))
    throw new ApiError(res.status, data?.error || res.statusText)
  }
  return data as T
}

export interface RuleCounter {
  chain: string
  packets: number
  bytes: number
}

export interface Status {
  version: string
  webVersion: string
  running: boolean
  pid: number
  uptimeSec: number
  rssKB: number
  autostart: boolean
  wanIf: string
  queue: string
  rules: RuleCounter[] | null
  strategy: string
  stubbornCount?: number
  stubbornStrategy?: string
  blockQuic?: boolean
  autoHostlist?: boolean
  autoHostlistCount?: number
  scope: string
  scanRunning: boolean
  router: Record<string, string>
  config: Record<string, string>
}

export interface Candidate {
  score: number
  coverage: string[]
  strategy: string
}

export interface ScanState {
  running: boolean
  domains: string
  status: string[]
  logTail: string[] | null
  finished: string
  candidates: Candidate[] | null
}

export interface SiteResult {
  domain: string
  ok: boolean
  code: string
}

export interface Preset {
  id: string
  name: string
  description: string
  strategy: string
  advanced?: boolean
}

export interface ProbeResult {
  domain: string
  ok: boolean
  code: number
  ms: number
  error?: string
  tlsVersion?: string
  location?: string
}

export interface PresetResult extends Preset {
  passed: number
  total: number
  avgMs: number
  results: ProbeResult[]
  sanity?: ProbeResult[]
  sanityPassed?: number
  sanityTotal?: number
  sanityAvgMs?: number
  breaksNormal?: boolean
  advanced?: boolean
  error?: string
}

export interface QuickScanState {
  running: boolean
  step: number
  total: number
  currentName: string
  domains: string
  confirm?: number
  tlsMode?: string
  stopOnFirst?: boolean
  baseline: ProbeResult[] | null
  baselineSanity?: ProbeResult[]
  baselineSanityAvgMs?: number
  results: PresetResult[] | null
  finished?: string
  error?: string
}

export interface SiteDetectResult {
  domain: string
  outcome: 'works' | 'fixed' | 'blocked' | 'broken' | 'fake_dns' | 'site_error' | 'error'
  blockType: string
  reason: string
  direct: ProbeResult
  through: ProbeResult
  tls12Direct?: ProbeResult
  tls12Through?: ProbeResult
  localIps?: string[]
  dohIps?: string[]
  fakeDns?: boolean
}

export interface DetectorState {
  running: boolean
  step: number
  total: number
  current: string
  domains: string
  checkDns: boolean
  tryTls12: boolean
  results: SiteDetectResult[]
  summary: Record<string, number>
  finished?: string
  error?: string
}

export interface DiagIPResult {
  ip: string
  cloudflare: boolean
  tcpOk: boolean
  connectMs: number
  error?: string
}

export interface DiagHTTPSResult {
  ip: string
  ok: boolean
  httpCode: number
  connectMs: number
  tlsMs: number
  totalMs: number
  tlsVersion?: string
  bytes: number
  server?: string
  location?: string
  title?: string
  cfChallenge: boolean
  error?: string
  tls12Ok?: boolean
  tls12Code?: number
  tls12Ms?: number
}

export interface DiagCFCandidate {
  ip: string
  httpCode: number
  ms: number
  title?: string
}

export interface DiagResult {
  domain: string
  checkedAt: string
  zapretRunning: boolean
  profile: 'main' | 'stubborn' | 'excluded' | 'stopped'
  verdict: 'works' | 'dpi_block' | 'ip_block' | 'dns_issue' | 'site_block' | 'site_error' | 'error'
  verdictTitle: string
  verdictDetail: string
  hints: string[]
  dnsStatus: 'ok' | 'differs' | 'hijacked' | 'missing_local' | 'nxdomain'
  localIps: string[]
  dohIps: string[]
  cloudflare: boolean
  ips: DiagIPResult[]
  https?: DiagHTTPSResult
  cfCandidates: DiagCFCandidate[]
  rawSummary: string
}

export interface WatchdogConfig {
  enabled: boolean
  autoHeal: boolean
  domains: string
  stubbornEnabled: boolean
  stubbornDomains: string
  intervalMin: number
  maxRetries: number
  cooldownMin: number
}

export interface WatchdogEvent {
  time: string
  kind: string
  message: string
}

export interface WatchdogProfileState {
  status: string
  failCount: number
  healFails: number
  cooldownUntil?: string
  lastReason?: string
  domains: ProbeResult[]
}

export interface WatchdogState {
  config: WatchdogConfig
  status: string
  failCount: number
  healFails: number
  lastCheck?: string
  nextCheck?: string
  cooldownUntil?: string
  lastReason?: string
  domains: ProbeResult[]
  main?: WatchdogProfileState
  stubborn?: WatchdogProfileState
  events: WatchdogEvent[]
}

export interface TrafficDevice {
  ip: string
  name: string
  flows: number
  bytes: number
}

export interface TrafficRow {
  device: string
  srcIp: string
  proto: string
  domain: string
  dstIp: string
  dport: number
  flows: number
  packets: number
  origPackets?: number
  replyPackets?: number
  bytes: number
  state: string
  stalled?: boolean
  profile: 'main' | 'stubborn' | 'excluded' | 'direct'
}

export interface TrafficResp {
  updated: string
  webOnly: boolean
  source: string
  devices: TrafficDevice[]
  rows: TrafficRow[]
}

export function fmtBytes(n: number): string {
  if (n < 1024) return n + ' B'
  const u = ['KB', 'MB', 'GB', 'TB']
  let i = -1
  do {
    n /= 1024
    i++
  } while (n >= 1024 && i < u.length - 1)
  return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i]
}

export function fmtDuration(s: number): string {
  if (s <= 0) return '—'
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  return `${m}m ${s % 60}s`
}

export function describeStrategy(raw: string): string {
  const parts: string[] = []
  if (/--lua-desync=wssize_fixer/.test(raw)) parts.push('Window shrink (fixer)')
  else if (/--lua-desync=wssize/.test(raw)) parts.push('Window shrink')
  if (/--lua-desync=syndata/.test(raw)) parts.push('Syndata')
  if (/--lua-desync=fake/.test(raw)) parts.push('Fake packet')
  if (/--lua-desync=hostfakesplit/.test(raw)) parts.push('Host fake split')
  if (/--lua-desync=multidisorder/.test(raw)) parts.push('Out-of-order split')
  if (/--lua-desync=multisplit/.test(raw)) parts.push('Split')
  if (/--lua-desync=fakedsplit/.test(raw)) parts.push('Fake split')
  if (/--lua-desync=tcpseg/.test(raw)) parts.push('TCP segment')
  if (/--lua-desync=oob/.test(raw)) parts.push('OOB urgent')
  const tags: string[] = []
  const pos = raw.match(/pos=([^:\s]+)/)
  if (pos) tags.push(`pos ${pos[1]}`)
  if (/padencap/.test(raw)) tags.push('padencap overlap')
  else if (/seqovl_pattern=fake_default_tls/.test(raw)) tags.push('fake TLS overlap')
  else if (/seqovl/.test(raw)) tags.push('overlap')
  const sni = raw.match(/sni=([^,:\s]+)/)
  const synBlob = raw.match(/--lua-desync=syndata:blob=(0x[0-9a-fA-F]+)/)
  if (sni) tags.push(`sni=${sni[1]}`)
  else if (synBlob) tags.push(synBlob[1])
  if (/badsum/.test(raw)) tags.push('bad checksum')
  if (/tcp_md5/.test(raw)) tags.push('TCP MD5')
  if (/tcp_ts_up/.test(raw)) tags.push('shifted timestamp')
  if (/blob=0x00000000/.test(raw)) tags.push('zero fake')
  if (/--lua-desync=send/.test(raw)) tags.push('+ extra send')
  const ttl = raw.match(/ip_ttl=(\d+)/)
  if (ttl) tags.push(`TTL ${ttl[1]}`)
  if (/ip_autottl/.test(raw)) tags.push('auto-TTL')
  const cutoff = raw.match(/cutoff=([A-Za-z0-9]+)/)
  if (cutoff) tags.push(`cutoff ${cutoff[1]}`)
  const base = parts.length ? parts.join(' + ') : 'Custom strategy'
  return tags.length ? `${base} (${tags.join(', ')})` : base
}

export function explainStrategy(raw: string): string {
  const s = (raw || '').trim()
  if (!s) return 'No strategy flags configured.'
  const bits: string[] = []

  if (/--lua-desync=wssize_fixer/.test(s)) {
    bits.push('shrinks the server TCP window to break up replies (with an auto-fix for sites that stall)')
  } else if (/--lua-desync=wssize/.test(s)) {
    bits.push('shrinks the TCP receive window so the server splits its reply into smaller pieces')
  }

  if (/--lua-desync=syndata/.test(s)) {
    bits.push('sends decoy data inside the very first connection packet (SYN)')
  }

  if (/--lua-desync=fake\b/.test(s)) {
    const tricks: string[] = []
    const ttl = s.match(/ip_ttl=(\d+)/)
    if (ttl) tricks.push(`TTL ${ttl[1]} so it expires before the server`)
    if (/ip_autottl/.test(s)) tricks.push('auto-TTL tuned to ISP distance')
    if (/badsum/.test(s)) tricks.push('an invalid checksum the server drops')
    if (/tcp_md5/.test(s)) tricks.push('a fake TCP MD5 option')
    if (/tcp_ts_up/.test(s)) tricks.push('a shifted TCP timestamp')
    bits.push(tricks.length ? `injects a decoy packet using ${tricks.join(' and ')}` : 'injects a decoy packet to confuse ISP inspection')
  }

  if (/--lua-desync=hostfakesplit/.test(s)) {
    bits.push('wraps the real website name between fake hostname segments')
  } else if (/--lua-desync=fakedsplit/.test(s)) {
    bits.push('splits the website name into small pieces mixed with fake data')
  }

  if (/--lua-desync=multidisorder/.test(s)) {
    if (/seqovl/.test(s)) {
      bits.push('splits the request into overlapping pieces sent out of order')
    } else if (/pos=sniext/.test(s)) {
      bits.push('splits the TLS hostname field and sends the pieces out of order')
    } else if (/pos=midsld/.test(s)) {
      bits.push('cuts the domain name in half and sends the pieces out of order')
    } else {
      bits.push('splits the request and sends the pieces out of order')
    }
  } else if (/--lua-desync=multisplit/.test(s)) {
    if (/seqovl/.test(s)) {
      bits.push('splits the request into overlapping TCP chunks')
    } else {
      bits.push('breaks the website name across multiple small TCP packets')
    }
  } else if (/--lua-desync=tcpseg/.test(s)) {
    bits.push(/seqovl/.test(s) ? 'resends the request as overlapping TCP segments' : 'sends the request as custom TCP segments')
  }

  if (/--lua-desync=oob/.test(s)) {
    bits.push('inserts an urgent (OOB) byte to throw off DPI parsers')
  }

  if (!bits.length) return 'Custom packet-modification flags.'
  const joined = bits.length === 1 ? bits[0] : bits.slice(0, -1).join(', ') + ', and ' + bits[bits.length - 1]
  return joined.charAt(0).toUpperCase() + joined.slice(1) + '.'
}
