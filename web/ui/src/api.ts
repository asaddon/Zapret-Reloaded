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
  baseline: ProbeResult[] | null
  baselineSanity?: ProbeResult[]
  baselineSanityAvgMs?: number
  results: PresetResult[] | null
  finished?: string
  error?: string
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
