import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert, Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, LinearProgress, List, ListItem, Paper, Stack, Switch, Tab, Tabs, TextField,
  ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import BoltIcon from '@mui/icons-material/BoltRounded'
import SearchIcon from '@mui/icons-material/TravelExploreRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import CheckIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorIcon from '@mui/icons-material/ErrorRounded'
import ExpandMoreIcon from '@mui/icons-material/ExpandMoreRounded'
import ExpandLessIcon from '@mui/icons-material/ExpandLessRounded'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import CodeIcon from '@mui/icons-material/CodeRounded'
import AddIcon from '@mui/icons-material/AddCircleOutlineRounded'
import DeleteIcon from '@mui/icons-material/DeleteOutlineRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Candidate, describeStrategy, explainStrategy, Preset, PresetResult, ProbeResult, QuickScanState, ScanState, SiteResult, Status } from '../api'
import { HelpTip, LogBox, Mono, Tip, toast } from '../components'

const SAMPLE_SITES = 'pornhub.com xvideos.com xnxx.com paradisehill.cc'

interface StubbornResp {
  path: string
  content: string
  strategy: string
  defaultStrategy: string
}

function sanitySummary(res?: PresetResult): { passed: number; total: number; avgMs: number } | null {
  const list = res?.sanity
  if (!res || !list?.length) return null
  if (res.sanityTotal) {
    return {
      passed: res.sanityPassed ?? 0,
      total: res.sanityTotal,
      avgMs: res.sanityAvgMs ?? 0,
    }
  }
  const ok = list.filter((r) => r.ok)
  const avgMs = ok.length ? Math.round(ok.reduce((sum, r) => sum + r.ms, 0) / ok.length) : 0
  return { passed: ok.length, total: list.length, avgMs }
}

function ProbeChips({ results, failColor = 'default' }: { results: ProbeResult[]; failColor?: 'default' | 'error' }) {
  return (
    <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', gap: 0.75 }} useFlexGap>
      {results.map((r) => (
        <Tooltip key={r.domain} title={r.ok ? `HTTP ${r.code} in ${r.ms} ms` : r.error || 'failed'}>
          <Chip
            size="small"
            icon={r.ok ? <CheckIcon /> : <ErrorIcon />}
            color={r.ok ? 'success' : failColor}
            variant="outlined"
            label={r.ok ? `${r.domain} · ${r.ms}ms` : `${r.domain} · ${r.error || 'blocked'}`}
          />
        </Tooltip>
      ))}
    </Stack>
  )
}

function CdnBadge({ res, baseCdnAvg }: { res?: PresetResult; baseCdnAvg: number }) {
  const s = sanitySummary(res)
  if (!s || !res || res.error) return null
  const delta = baseCdnAvg > 0 && s.avgMs > 0 ? s.avgMs - baseCdnAvg : 0
  const deltaStr = baseCdnAvg > 0 && s.avgMs > 0 && delta !== 0 ? ` (${delta > 0 ? '+' : ''}${delta} ms)` : ''
  const tip = `CDN check: ${s.passed}/${s.total} reachable${s.avgMs > 0 ? ` · avg ${s.avgMs} ms${deltaStr}` : ''}`
  if (res.breaksNormal) {
    return (
      <Tooltip title={tip}>
        <Chip size="small" color="error" label="Breaks CDN" />
      </Tooltip>
    )
  }
  const slow = baseCdnAvg > 0 && s.avgMs - baseCdnAvg >= 150
  const label = slow
    ? `CDN · ${s.avgMs} ms (+${delta} ms)`
    : s.avgMs > 0
      ? `CDN OK · ${s.avgMs} ms`
      : `CDN ${s.passed}/${s.total}`
  return (
    <Tooltip title={tip}>
      <Chip size="small" variant="outlined" color={slow ? 'warning' : 'success'} label={label} />
    </Tooltip>
  )
}

function BaselineSummary({
  baseline,
  baselineSanity,
  baseCdnAvg,
}: {
  baseline?: ProbeResult[] | null
  baselineSanity?: ProbeResult[]
  baseCdnAvg: number
}) {
  if (!baseline?.length) return null
  const blocked = baseline.filter((b) => !b.ok)
  const open = baseline.filter((b) => b.ok)
  const cdnText = baseCdnAvg > 0 ? ` · CDN baseline ${baseCdnAvg} ms` : ''
  const cdnTip = baselineSanity?.length
    ? baselineSanity.map((r) => `${r.domain}: ${r.ok ? `${r.ms} ms` : r.error || 'failed'}`).join(' · ')
    : ''
  return (
    <Tooltip title={cdnTip} placement="bottom-start">
      <Alert severity={blocked.length ? 'info' : 'success'} sx={{ py: 0.5 }}>
        {blocked.length > 0 ? (
          <>
            Without bypass: <strong>{blocked.map((b) => b.domain).join(', ')}</strong> blocked
            {open.length > 0 && ` · ${open.map((b) => b.domain).join(', ')} reachable`}
            {cdnText}.
          </>
        ) : (
          <>
            Without bypass: all tested sites ({open.map((b) => b.domain).join(', ')}) reachable directly{cdnText}.
          </>
        )}
      </Alert>
    </Tooltip>
  )
}

interface StrategyRowProps {
  title: string
  subtitle: string
  strategy: string
  liveRes?: PresetResult
  baseCdnAvg: number
  isBest: boolean
  isCurrent: boolean
  isCurrentStubborn: boolean
  showStubbornAction?: boolean
  isStubborn?: boolean
  showStubbornBadge?: boolean
  detailsOpen: boolean
  isTrying: boolean
  isApplying: boolean
  isApplyingStubborn: boolean
  disableTest: boolean
  disableApply: boolean
  disableApplyStubborn: boolean
  onToggleDetails: () => void
  onTest: () => void
  onApply: () => void
  onApplyStubborn: () => void
}

function StrategyRow({
  title,
  subtitle,
  strategy,
  liveRes,
  baseCdnAvg,
  isBest,
  isCurrent,
  isCurrentStubborn,
  showStubbornAction = true,
  isStubborn,
  showStubbornBadge,
  detailsOpen,
  isTrying,
  isApplying,
  isApplyingStubborn,
  disableTest,
  disableApply,
  disableApplyStubborn,
  onToggleDetails,
  onTest,
  onApply,
  onApplyStubborn,
}: StrategyRowProps) {
  const failedSanity = (liveRes?.sanity || []).filter((s) => !s.ok).map((s) => s.domain)
  return (
    <ListItem divider disableGutters sx={{ display: 'block', py: 1.5 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.25 }} useFlexGap>
            <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
            {isBest && (
              <Tip title="Top-ranked strategy from the latest scan (fastest safe match).">
                <Chip size="small" color="success" label="Best" />
              </Tip>
            )}
            {isCurrent && (
              <Tip title="Currently active as your main strategy for all web traffic.">
                <Chip size="small" color="primary" label="Active" />
              </Tip>
            )}
            {isCurrentStubborn && showStubbornAction && (
              <Tip title="Currently active for your Stubborn sites list.">
                <Chip size="small" color="info" label="Active (Stubborn)" />
              </Tip>
            )}
            {showStubbornBadge && isStubborn && (
              <Tip title="Stronger preset meant for stubborn sites (window shrink or SNI tricks).">
                <Chip size="small" variant="outlined" label="Stubborn" />
              </Tip>
            )}
            {liveRes && !liveRes.error && (
              <Tip title="Sites reached out of total tested, and average response time across working sites.">
                <Chip
                  size="small"
                  variant="outlined"
                  color={liveRes.passed === liveRes.total ? 'success' : liveRes.passed > 0 ? 'warning' : 'default'}
                  label={liveRes.passed > 0 ? `${liveRes.passed}/${liveRes.total} · ${liveRes.avgMs} ms` : `0/${liveRes.total}`}
                />
              </Tip>
            )}
            <CdnBadge res={liveRes} baseCdnAvg={baseCdnAvg} />
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {subtitle}
          </Typography>
        </Box>

        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexShrink: 0, flexWrap: 'wrap' }} useFlexGap>
          <Tip title="Show per-site timings, CDN results, and raw engine flags.">
            <Button
              size="small"
              color="inherit"
              endIcon={detailsOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
              onClick={onToggleDetails}
            >
              Details
            </Button>
          </Tip>
          <Tip title="Test just this strategy against the sites above without interrupting your running bypass.">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button
                size="small"
                variant="outlined"
                startIcon={<PlayIcon />}
                disabled={disableTest}
                onClick={onTest}
              >
                {isTrying ? 'Testing…' : 'Test'}
              </Button>
            </Box>
          </Tip>
          {showStubbornAction && (
            <Tip title="Apply only for Stubborn sites (keeps your fast Main strategy unchanged).">
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Button
                  size="small"
                  color="info"
                  variant="outlined"
                  disabled={disableApplyStubborn}
                  onClick={onApplyStubborn}
                >
                  {isApplyingStubborn ? 'Applying…' : isCurrentStubborn ? 'Stubborn ✓' : 'Stubborn'}
                </Button>
              </Box>
            </Tip>
          )}
          <Tip title={isCurrent ? 'Already active as your main strategy.' : 'Activate as your main strategy and verify it against your test sites (with one-tap rollback).'}>
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button
                size="small"
                variant={isBest && !isCurrent ? 'contained' : 'outlined'}
                color={liveRes?.breaksNormal ? 'warning' : 'primary'}
                disabled={disableApply}
                onClick={onApply}
              >
                {isApplying ? 'Applying…' : isCurrent ? 'Active' : 'Apply'}
              </Button>
            </Box>
          </Tip>
        </Stack>
      </Stack>

      {liveRes?.breaksNormal && (
        <Alert severity="warning" sx={{ mt: 1, py: 0.25 }}>
          Breaks normal site(s): {failedSanity.join(', ') || 'nearby CDN'} — avoid this strategy.
        </Alert>
      )}

      {liveRes?.error && (
        <Alert severity="error" sx={{ mt: 1, py: 0.25 }}>
          {liveRes.error}
        </Alert>
      )}

      <Collapse in={detailsOpen}>
        <Box
          sx={{
            mt: 1.25,
            p: 1.5,
            borderRadius: 1.5,
            bgcolor: 'action.hover',
            display: 'flex',
            flexDirection: 'column',
            gap: 1.25,
          }}
        >
          {liveRes && !liveRes.error && liveRes.results?.length > 0 && (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
              <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44 }}>
                Sites
              </Typography>
              <ProbeChips results={liveRes.results} />
            </Stack>
          )}
          {liveRes && !liveRes.error && liveRes.sanity && liveRes.sanity.length > 0 && (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
              <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44 }}>
                CDN
              </Typography>
              <ProbeChips results={liveRes.sanity} failColor="error" />
            </Stack>
          )}
          <Mono>{strategy}</Mono>
        </Box>
      </Collapse>
    </ListItem>
  )
}

type SubTab = 'quick' | 'deep' | 'custom'
type PresetFilter = 'standard' | 'stubborn' | 'all'

export default function Strategy() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status') })
  const presets = useQuery({ queryKey: ['presets'], queryFn: () => api<Preset[]>('/presets'), staleTime: Infinity })
  const stubborn = useQuery({ queryKey: ['stubborn'], queryFn: () => api<StubbornResp>('/stubborn') })
  const qs = useQuery({
    queryKey: ['quickscan'],
    queryFn: () => api<QuickScanState>('/quickscan'),
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  })
  const deep = useQuery({
    queryKey: ['scan'],
    queryFn: () => api<ScanState>('/scan'),
    refetchInterval: (q) => (q.state.data?.running ? 4000 : false),
  })
  const bench = useQuery({
    queryKey: ['deepbench'],
    queryFn: () => api<QuickScanState>('/scan/benchmark'),
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  })
  const winners = useQuery({
    queryKey: ['winners'],
    queryFn: () => api<Preset[]>('/quickscan/winners'),
  })

  const [confirmRounds, setConfirmRounds] = useState<number>(1)
  const [tlsMode, setTlsMode] = useState<'auto' | '1.2' | '1.3'>('auto')
  const [stopOnFirst, setStopOnFirst] = useState(false)

  const [subTab, setSubTab] = useState<SubTab>('quick')
  const tabInit = useRef(false)
  const [filter, setFilter] = useState<PresetFilter>('standard')
  const [filterTouched, setFilterTouched] = useState(false)

  const [domains, setDomains] = useState('')
  const domainsInit = useRef(false)
  const [showCurrentFlags, setShowCurrentFlags] = useState(false)
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({})
  const [tryingKey, setTryingKey] = useState<string | null>(null)
  const [tryCache, setTryCache] = useState<Record<string, PresetResult>>({})
  const [applying, setApplying] = useState<string | null>(null)
  const [applyingStubborn, setApplyingStubborn] = useState<string | null>(null)
  const [applyResults, setApplyResults] = useState<{ res: SiteResult[] } | null>(null)
  const [addingStubborn, setAddingStubborn] = useState(false)

  const [custom, setCustom] = useState('')
  const [customTry, setCustomTry] = useState<PresetResult | null>(null)
  const [confirmDeep, setConfirmDeep] = useState(false)
  const [confirmClearDeep, setConfirmClearDeep] = useState(false)
  const [clearingDeep, setClearingDeep] = useState(false)
  const [showDeepLog, setShowDeepLog] = useState(false)

  useEffect(() => {
    if (domainsInit.current) return
    const prefill = sessionStorage.getItem('zr-prefill-domains')
    if (prefill) {
      sessionStorage.removeItem('zr-prefill-domains')
      domainsInit.current = true
      setDomains(prefill)
      return
    }
    const d = qs.data?.domains || deep.data?.domains
    if (d) {
      domainsInit.current = true
      setDomains(d)
    }
  }, [qs.data?.domains, deep.data?.domains])

  useEffect(() => {
    if (tabInit.current || !deep.data) return
    tabInit.current = true
    if (deep.data.running) setSubTab('deep')
  }, [deep.data])

  const current = st.data?.strategy || ''
  const matchedPreset = useMemo(
    () => presets.data?.find((p) => p.strategy === current) || null,
    [presets.data, current],
  )

  const q = qs.data
  const ds = deep.data
  const db = bench.data
  const scanBusy = !!q?.running || !!db?.running || !!tryingKey

  const presetRows: Array<Preset & { scan?: PresetResult }> = useMemo(() => {
    const presetMeta = new Map<string, Preset>()
    presets.data?.forEach((p) => presetMeta.set(p.id, p))
    const byId = new Map<string, PresetResult>()
    q?.results?.forEach((r) => byId.set(r.id, r))
    if (q?.results?.length) {
      const ranked = q.results.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        strategy: r.strategy,
        advanced: r.advanced ?? presetMeta.get(r.id)?.advanced,
        scan: r,
      }))
      const rest = (presets.data || []).filter((p) => !byId.has(p.id)).map((p) => ({ ...p, scan: undefined }))
      return [...ranked, ...rest]
    }
    return (presets.data || []).map((p) => ({ ...p, scan: undefined }))
  }, [q?.results, presets.data])

  const standardRows = useMemo(() => presetRows.filter((p) => !p.advanced), [presetRows])
  const stubbornRows = useMemo(() => presetRows.filter((p) => !!p.advanced), [presetRows])

  const stdAllPassed = useMemo(
    () => standardRows.some((p) => p.scan && !p.scan.breaksNormal && p.scan.total > 0 && p.scan.passed === p.scan.total),
    [standardRows],
  )
  const stubbornWorkedCount = useMemo(
    () => stubbornRows.filter((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal).length,
    [stubbornRows],
  )

  useEffect(() => {
    if (filterTouched) return
    const activeIsStubborn = !!matchedPreset?.advanced
    if ((q?.results?.length && !stdAllPassed && stubbornWorkedCount > 0) || activeIsStubborn) {
      setFilter('stubborn')
    }
  }, [filterTouched, q?.results?.length, stdAllPassed, stubbornWorkedCount, matchedPreset?.advanced])

  const visiblePresets = useMemo(() => {
    if (filter === 'standard') return standardRows
    if (filter === 'stubborn') return stubbornRows
    return presetRows
  }, [filter, standardRows, stubbornRows, presetRows])

  const bestPresetId = useMemo(() => {
    const topStd = standardRows.find((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal)?.scan
    const topAdv = stubbornRows.find((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal)?.scan
    if (topStd && (!topAdv || topAdv.passed <= topStd.passed)) return topStd.id
    return topAdv?.id ?? null
  }, [standardRows, stubbornRows])

  const baseCdnAvg = useMemo(() => {
    if (q?.baselineSanityAvgMs) return q.baselineSanityAvgMs
    const ok = (q?.baselineSanity || []).filter((r) => r.ok)
    return ok.length ? Math.round(ok.reduce((sum, r) => sum + r.ms, 0) / ok.length) : 0
  }, [q?.baselineSanityAvgMs, q?.baselineSanity])

  const deepBaseCdnAvg = useMemo(() => {
    if (db?.baselineSanityAvgMs) return db.baselineSanityAvgMs
    const ok = (db?.baselineSanity || []).filter((r) => r.ok)
    return ok.length ? Math.round(ok.reduce((sum, r) => sum + r.ms, 0) / ok.length) : 0
  }, [db?.baselineSanityAvgMs, db?.baselineSanity])

  const deepRows = useMemo(() => {
    const cands = ds?.candidates || []
    const byStrat = new Map<string, PresetResult>()
    db?.results?.forEach((r) => byStrat.set(r.strategy, r))
    const rows = cands.map((c: Candidate, origIdx: number) => {
      const key = `deep-${origIdx}`
      const benchRes = byStrat.get(c.strategy)
      const liveRes = tryCache[key] || benchRes
      return { c, origIdx, key, benchRes, liveRes }
    })
    if (db?.results?.length) {
      rows.sort((a, b) => {
        const ab = a.benchRes
        const bb = b.benchRes
        if (!!ab !== !!bb) return ab ? -1 : 1
        if (ab && bb) {
          if (!!ab.breaksNormal !== !!bb.breaksNormal) return ab.breaksNormal ? 1 : -1
          if (ab.passed !== bb.passed) return bb.passed - ab.passed
          if (ab.passed > 0 && ab.avgMs !== bb.avgMs) return ab.avgMs - bb.avgMs
        }
        return a.origIdx - b.origIdx
      })
    }
    return rows
  }, [ds?.candidates, db?.results, tryCache])

  const bestDeepKey = useMemo(() => {
    const winner = deepRows.find((r) => r.benchRes && !r.benchRes.error && r.benchRes.passed > 0 && !r.benchRes.breaksNormal)
    return winner?.key ?? null
  }, [deepRows])

  const blockedBaseline = useMemo(() => q?.baseline?.filter((b) => !b.ok) || [], [q?.baseline])
  const existingStubbornSet = useMemo(() => {
    const set = new Set<string>()
    ;(stubborn.data?.content || '')
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l && !l.startsWith('#'))
      .forEach((l) => set.add(l))
    return set
  }, [stubborn.data?.content])
  const stubbornOnlyDomains = useMemo(() => {
    const stdUnblocked = new Set<string>()
    for (const p of standardRows) {
      if (!p.scan || p.scan.breaksNormal) continue
      for (const r of p.scan.results || []) {
        if (r.ok) stdUnblocked.add(r.domain.toLowerCase())
      }
    }
    const stubUnblocked = new Set<string>()
    for (const p of stubbornRows) {
      if (!p.scan || p.scan.breaksNormal) continue
      for (const r of p.scan.results || []) {
        if (r.ok) stubUnblocked.add(r.domain.toLowerCase())
      }
    }
    return blockedBaseline
      .map((b) => b.domain)
      .filter((d) => !stdUnblocked.has(d.toLowerCase()) && stubUnblocked.has(d.toLowerCase()))
  }, [blockedBaseline, standardRows, stubbornRows])
  const missingStubborn = useMemo(
    () => stubbornOnlyDomains.filter((d) => !existingStubbornSet.has(d.toLowerCase())),
    [stubbornOnlyDomains, existingStubbornSet],
  )
  const showStubbornShortcut = !q?.running && stubbornOnlyDomains.length > 0

  const startQuickScan = async () => {
    try {
      setTryCache({})
      await api('/quickscan', 'POST', {
        domains,
        confirm: confirmRounds,
        tlsMode,
        stopOnFirst,
        useWinners: true,
      })
      toast('Quick scan started — your bypass stays active', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['quickscan'] })
    qc.invalidateQueries({ queryKey: ['winners'] })
  }

  const forgetWinners = async () => {
    try {
      await api('/quickscan/winners', 'DELETE')
      qc.invalidateQueries({ queryKey: ['winners'] })
      toast('Cleared remembered winners')
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  const cancelQuickScan = async () => {
    try {
      await api('/quickscan', 'DELETE')
      toast('Quick scan cancelled', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ['quickscan'] }), 800)
  }

  const tryOne = async (key: string, strategy: string) => {
    setTryingKey(key)
    try {
      const r = await api<PresetResult>('/strategy/try', 'POST', { strategy, domains })
      if (key === '__custom__') {
        setCustomTry(r)
      } else {
        setTryCache((prev) => ({ ...prev, [key]: r }))
      }
      if (r.breaksNormal) {
        const bad = (r.sanity || []).filter((s) => !s.ok).map((s) => s.domain).join(', ')
        toast(`Warning: breaks normal site(s)${bad ? ` (${bad})` : ''}`, 'warning')
      } else {
        toast(
          r.passed === r.total
            ? `Works on ${r.passed}/${r.total} site(s) (${r.avgMs} ms)`
            : `Unblocked ${r.passed}/${r.total} site(s)`,
          r.passed > 0 ? 'success' : 'warning',
        )
      }
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setTryingKey(null)
    }
  }

  const apply = async (strategy: string) => {
    setApplying(strategy)
    try {
      const r = await api<{ results: SiteResult[] }>('/strategy/apply', 'POST', { strategy })
      setApplyResults({ res: r.results })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setApplying(null)
      qc.invalidateQueries({ queryKey: ['status'] })
    }
  }

  const applyStubborn = async (strategy: string) => {
    setApplyingStubborn(strategy)
    try {
      await api('/stubborn', 'PUT', { strategy, restart: true })
      if ((st.data?.stubbornCount ?? 0) > 0) {
        toast('Stubborn strategy applied')
      } else {
        toast('Stubborn strategy saved — add domains in Settings → Stubborn sites to activate', 'info')
      }
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setApplyingStubborn(null)
      qc.invalidateQueries({ queryKey: ['status'] })
      qc.invalidateQueries({ queryKey: ['stubborn'] })
    }
  }

  const revert = async () => {
    try {
      await api('/strategy/revert', 'POST')
      toast('Previous strategy restored')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setApplyResults(null)
    qc.invalidateQueries({ queryKey: ['status'] })
  }

  const stubbornEntries = useMemo(
    () =>
      (stubborn.data?.content || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#')),
    [stubborn.data?.content],
  )

  const fillStubborn = () => {
    if (!stubbornEntries.length) return
    if (stubbornEntries.length > 10) toast('Filled first 10 stubborn sites', 'info')
    setDomains(stubbornEntries.slice(0, 10).join(' '))
  }

  const addBlockedToStubborn = async () => {
    if (!missingStubborn.length) return
    setAddingStubborn(true)
    try {
      const existing = (stubborn.data?.content || '').trimEnd()
      const merged = existing ? `${existing}\n${missingStubborn.join('\n')}` : missingStubborn.join('\n')
      await api('/stubborn', 'PUT', {
        content: merged,
        strategy: stubborn.data?.strategy || stubborn.data?.defaultStrategy || '',
        restart: true,
      })
      toast(`Added ${missingStubborn.join(', ')} to Stubborn sites`)
      qc.invalidateQueries({ queryKey: ['stubborn'] })
      qc.invalidateQueries({ queryKey: ['status'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setAddingStubborn(false)
    }
  }

  const startDeepScan = async () => {
    setConfirmDeep(false)
    try {
      await api('/scan', 'POST', { domains })
      toast('Deep scan started', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries()
  }

  const cancelDeepScan = async () => {
    try {
      await api('/scan', 'DELETE')
      toast('Deep scan cancelled, Zapret-Reloaded is being restored', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries(), 2000)
  }

  const startDeepBench = async () => {
    try {
      await api('/scan/benchmark', 'POST', { domains: domains.trim() || ds?.domains || '' })
      toast('Benchmarking Deep Scan candidates — your bypass stays active', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['deepbench'] })
  }

  const cancelDeepBench = async () => {
    try {
      await api('/scan/benchmark', 'DELETE')
      toast('Benchmark cancelled', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ['deepbench'] }), 800)
  }

  const clearDeepResults = async () => {
    setConfirmClearDeep(false)
    setClearingDeep(true)
    try {
      await api('/scan/results', 'DELETE')
      setTryCache((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith('deep-'))))
      setOpenDetails((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith('deep-'))))
      qc.invalidateQueries({ queryKey: ['scan'] })
      qc.invalidateQueries({ queryKey: ['deepbench'] })
      toast('Deep Scan results cleared')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setClearingDeep(false)
    }
  }

  const toggleDetails = (key: string) => setOpenDetails((prev) => ({ ...prev, [key]: !prev[key] }))

  const progressPct = q?.total ? Math.min(100, Math.round((q.step / q.total) * 100)) : 0
  const deepProgressPct = db?.total ? Math.min(100, Math.round((db.step / db.total) * 100)) : 0
  const allOk = applyResults?.res.every((r) => r.ok)
  const anyOk = applyResults?.res.some((r) => r.ok)
  const stubbornCount = st.data?.stubbornCount ?? 0
  const stubbornStrat = st.data?.stubbornStrategy || stubborn.data?.strategy || ''
  const stubbornPreset = useMemo(
    () => (stubbornStrat ? presets.data?.find((p) => p.strategy === stubbornStrat) || null : null),
    [presets.data, stubbornStrat],
  )
  const deepLabel = ds?.running || db?.running
    ? 'Deep Scan · Running'
    : ds?.candidates?.length
      ? `Deep Scan (${ds.candidates.length})`
      : 'Deep Scan'
  const hasDeepResults = !!(ds?.candidates?.length || db?.results?.length || db?.finished)

  const inputDisabled = !!q?.running || !!ds?.running || !!db?.running

  return (
    <Stack spacing={2.5}>
      {/* Compact active strategy header */}
      <Paper variant="outlined" sx={{ p: 2.5 }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.4 }}>
              Active strategy
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.25 }} useFlexGap>
              <Typography variant="h6" sx={{ fontWeight: 600 }}>
                {matchedPreset ? matchedPreset.name : describeStrategy(current)}
              </Typography>
              <Chip size="small" color="primary" label="Active" />
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {matchedPreset ? matchedPreset.description : explainStrategy(current)}
            </Typography>
            {stubbornCount > 0 && (
              <Box sx={{ mt: 1.5, pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                  <Typography variant="body2" color="text.secondary">
                    Stubborn ({stubbornCount} {stubbornCount === 1 ? 'site' : 'sites'}):
                  </Typography>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {stubbornPreset ? stubbornPreset.name : stubbornStrat ? describeStrategy(stubbornStrat) : 'Window shrink'}
                  </Typography>
                  <Tip title="Click to manage the Stubborn sites list and strategy in Settings.">
                    <Chip
                      size="small"
                      color="info"
                      variant="outlined"
                      clickable
                      label="Multi-profile"
                      onClick={() => (window.location.hash = 'settings')}
                    />
                  </Tip>
                </Stack>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                  {stubbornPreset ? stubbornPreset.description : explainStrategy(stubbornStrat)}
                </Typography>
              </Box>
            )}
          </Box>
          <Tip title="Show or hide the raw engine flags for your active strategy.">
            <Button
              size="small"
              color="inherit"
              startIcon={<CodeIcon />}
              onClick={() => setShowCurrentFlags((v) => !v)}
              sx={{ flexShrink: 0 }}
            >
              {showCurrentFlags ? 'Hide flags' : 'Flags'}
            </Button>
          </Tip>
        </Stack>
        <Collapse in={showCurrentFlags}>
          <Stack spacing={1.25} sx={{ mt: 1.5 }}>
            {stubbornCount > 0 && stubbornStrat ? (
              <>
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    Main
                  </Typography>
                  <Mono>{current || '…'}</Mono>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    Stubborn ({stubbornCount} {stubbornCount === 1 ? 'site' : 'sites'})
                  </Typography>
                  <Mono>{stubbornStrat}</Mono>
                </Box>
              </>
            ) : (
              <Mono>{current || '…'}</Mono>
            )}
          </Stack>
        </Collapse>
      </Paper>

      {/* Shared workspace card */}
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Box sx={{ px: 2.5, pt: 2.5, pb: 1.5 }}>
          <TextField
            label="Sites or URLs to test (space separated)"
            value={domains}
            onChange={(e) => setDomains(e.target.value)}
            fullWidth
            size="small"
            disabled={inputDisabled}
            placeholder="pornhub.com https://example.com/..."
          />
          <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap' }} useFlexGap>
            <Tip title="Fills a default mix of commonly blocked test sites.">
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Chip
                  size="small"
                  variant="outlined"
                  clickable
                  label="Fill sample"
                  onClick={() => setDomains(SAMPLE_SITES)}
                  disabled={inputDisabled}
                />
              </Box>
            </Tip>
            {stubbornEntries.length > 0 && (
              <Tip title="Loads up to 10 domains from your Stubborn sites list.">
                <Box component="span" sx={{ display: 'inline-flex' }}>
                  <Chip
                    size="small"
                    variant="outlined"
                    clickable
                    label={`Fill stubborn (${stubbornEntries.length})`}
                    onClick={fillStubborn}
                    disabled={inputDisabled}
                  />
                </Box>
              </Tip>
            )}
          </Stack>
        </Box>

        <Tabs
          value={subTab}
          onChange={(_, v: SubTab) => setSubTab(v)}
          sx={{ px: 2.5, borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab value="quick" label={<Tip title="Safely tests curated presets in seconds without interrupting your live bypass."><span>Quick Finder</span></Tip>} sx={{ minHeight: 46 }} />
          <Tab value="deep" label={<Tip title="Exhaustive blockcheck2 scan for rare ISPs (pauses live bypass while running)."><span>{deepLabel}</span></Tip>} sx={{ minHeight: 46 }} />
          <Tab value="custom" label={<Tip title="Paste and safely test custom Zapret-Reloaded flags."><span>Custom</span></Tip>} sx={{ minHeight: 46 }} />
        </Tabs>

        <Box sx={{ p: 2.5 }}>
          {/* TAB 1: Quick Finder */}
          {subTab === 'quick' && (
            <Stack spacing={2}>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.5}
                sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
              >
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={filter}
                  onChange={(_, v: PresetFilter | null) => {
                    if (!v) return
                    setFilterTouched(true)
                    setFilter(v)
                  }}
                >
                  <ToggleButton value="standard">
                    <Tip title="Fast, everyday bypass presets suitable as your main strategy.">
                      <span>Standard ({standardRows.length})</span>
                    </Tip>
                  </ToggleButton>
                  <ToggleButton value="stubborn">
                    <Tip title="Stronger window-shrink and overlap presets for hard-to-unblock sites.">
                      <span>Stubborn ({stubbornRows.length})</span>
                    </Tip>
                  </ToggleButton>
                  <ToggleButton value="all">
                    <Tip title="Show both Standard and Stubborn presets together.">
                      <span>All ({presetRows.length})</span>
                    </Tip>
                  </ToggleButton>
                </ToggleButtonGroup>

                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Tip title="Quick Scan runs in an isolated firewall queue so your devices stay online the whole time.">
                    <Chip size="small" color="success" variant="outlined" label="Zero disruption" />
                  </Tip>
                  {q?.running ? (
                    <Button variant="outlined" color="error" startIcon={<CancelIcon />} onClick={cancelQuickScan}>
                      Cancel
                    </Button>
                  ) : (
                    <Tip title="Tests presets in isolation and ranks them by sites unblocked, CDN safety, and speed.">
                      <Box component="span" sx={{ display: 'inline-flex' }}>
                        <Button
                          variant="contained"
                          startIcon={<BoltIcon />}
                          onClick={startQuickScan}
                          disabled={!domains.trim() || scanBusy || !!ds?.running}
                        >
                          Quick Scan
                        </Button>
                      </Box>
                    </Tip>
                  )}
                </Stack>
              </Stack>

              {/* Compact Discovery options */}
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.5}
                sx={{ alignItems: { sm: 'center' }, flexWrap: 'wrap' }}
                useFlexGap
              >
                <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                    Confirm
                    <HelpTip title="How many back-to-back checks each preset must pass per site (2× or 3× filters out flaky matches)." />
                  </Typography>
                  <ToggleButtonGroup
                    size="small"
                    exclusive
                    value={confirmRounds}
                    onChange={(_, v) => v && setConfirmRounds(v)}
                    disabled={!!q?.running}
                  >
                    <ToggleButton value={1} sx={{ py: 0.25, px: 1 }}>1×</ToggleButton>
                    <ToggleButton value={2} sx={{ py: 0.25, px: 1 }}>2×</ToggleButton>
                    <ToggleButton value={3} sx={{ py: 0.25, px: 1 }}>3×</ToggleButton>
                  </ToggleButtonGroup>
                </Stack>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                    TLS
                    <HelpTip title="Auto lets the server pick TLS 1.2 or 1.3. Force 1.2 or 1.3 to test strict sites." />
                  </Typography>
                  <ToggleButtonGroup
                    size="small"
                    exclusive
                    value={tlsMode}
                    onChange={(_, v) => v && setTlsMode(v)}
                    disabled={!!q?.running}
                  >
                    <ToggleButton value="auto" sx={{ py: 0.25, px: 1 }}>Auto</ToggleButton>
                    <ToggleButton value="1.2" sx={{ py: 0.25, px: 1 }}>1.2</ToggleButton>
                    <ToggleButton value="1.3" sx={{ py: 0.25, px: 1 }}>1.3</ToggleButton>
                  </ToggleButtonGroup>
                </Stack>
                <FormControlLabel
                  control={<Switch size="small" checked={stopOnFirst} onChange={(e) => setStopOnFirst(e.target.checked)} disabled={!!q?.running} />}
                  label={
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                      Stop on first match
                      <HelpTip title="Stops scanning as soon as one safe preset unblocks every site above — fastest when paired with saved winners." />
                    </Typography>
                  }
                />
                {!!winners.data?.length && (
                  <Tooltip
                    arrow
                    enterTouchDelay={0}
                    title={
                      <Box sx={{ py: 0.25 }}>
                        <Typography variant="caption" sx={{ fontWeight: 600, display: 'block' }}>
                          Tested first on your next Quick Scan
                        </Typography>
                        <Typography variant="caption" sx={{ display: 'block', opacity: 0.85, mb: 0.5 }}>
                          Remembered from past scans so &ldquo;Stop on first match&rdquo; finishes faster. Click × to forget.
                        </Typography>
                        {winners.data.map((w, i) => (
                          <Typography key={w.id || `${w.strategy}-${i}`} variant="caption" sx={{ display: 'block' }}>
                            • {w.name || describeStrategy(w.strategy)}
                          </Typography>
                        ))}
                      </Box>
                    }
                  >
                    <Chip
                      size="small"
                      variant="outlined"
                      label={`${winners.data.length} saved winner${winners.data.length === 1 ? '' : 's'}`}
                      onDelete={q?.running ? undefined : forgetWinners}
                    />
                  </Tooltip>
                )}
              </Stack>

              {q?.running && (
                <Box>
                  <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.75 }}>
                    <Typography variant="body2" color="text.secondary">
                      {q.currentName || 'Preparing isolated test…'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {Math.min(q.step + 1, q.total)} / {q.total}
                    </Typography>
                  </Stack>
                  <LinearProgress variant="determinate" value={progressPct} />
                </Box>
              )}

              {q?.error && <Alert severity="error">{q.error}</Alert>}

              <BaselineSummary
                baseline={q?.baseline}
                baselineSanity={q?.baselineSanity}
                baseCdnAvg={baseCdnAvg}
              />

              {showStubbornShortcut && (
                <Alert
                  severity="info"
                  action={
                    <Button
                      color="inherit"
                      size="small"
                      startIcon={<AddIcon />}
                      disabled={addingStubborn || missingStubborn.length === 0}
                      onClick={addBlockedToStubborn}
                    >
                      {missingStubborn.length === 0
                        ? 'In Stubborn sites'
                        : missingStubborn.length === 1
                          ? `Add ${missingStubborn[0]}`
                          : `Add ${missingStubborn.length} to Stubborn`}
                    </Button>
                  }
                >
                  {missingStubborn.length === 0 ? (
                    <>
                      Only stubborn presets unblocked <strong>{stubbornOnlyDomains.join(', ')}</strong> — already in your Stubborn sites list.
                    </>
                  ) : missingStubborn.length === stubbornOnlyDomains.length ? (
                    <>
                      Only stubborn presets unblocked <strong>{stubbornOnlyDomains.join(', ')}</strong>. Keep your fast main strategy and route just{' '}
                      {stubbornOnlyDomains.length === 1 ? 'this site' : 'these sites'} through Stubborn sites.
                    </>
                  ) : (
                    <>
                      Only stubborn presets unblocked <strong>{stubbornOnlyDomains.join(', ')}</strong>. Add{' '}
                      <strong>{missingStubborn.join(', ')}</strong> to Stubborn sites (others already listed).
                    </>
                  )}
                </Alert>
              )}

              {q?.finished && !q.running && (
                <Typography variant="caption" color="text.secondary">
                  Last quick scan: {new Date(q.finished).toLocaleString()} · {q.domains}
                </Typography>
              )}

              <List disablePadding>
                {visiblePresets.map((p) => {
                  const liveRes = tryCache[p.id] || p.scan
                  const isCurrent = p.strategy === current
                  const isCurrentStubborn = !!stubbornStrat && p.strategy.trim() === stubbornStrat.trim()
                  const isBest = p.id === bestPresetId && !!p.scan && p.scan.passed > 0 && !p.scan.breaksNormal
                  return (
                    <StrategyRow
                      key={p.id}
                      title={p.name}
                      subtitle={p.description}
                      strategy={p.strategy}
                      liveRes={liveRes}
                      baseCdnAvg={baseCdnAvg}
                      isBest={isBest}
                      isCurrent={isCurrent}
                      isCurrentStubborn={isCurrentStubborn}
                      showStubbornAction={stubbornCount > 0 || filter === 'stubborn'}
                      isStubborn={!!p.advanced}
                      showStubbornBadge={filter === 'all'}
                      detailsOpen={!!openDetails[p.id]}
                      isTrying={tryingKey === p.id}
                      isApplying={applying === p.strategy}
                      isApplyingStubborn={applyingStubborn === p.strategy}
                      disableTest={scanBusy || !!ds?.running || !domains.trim()}
                      disableApply={isCurrent || !!applying || !!applyingStubborn || !!ds?.running}
                      disableApplyStubborn={isCurrentStubborn || !!applying || !!applyingStubborn || !!ds?.running}
                      onToggleDetails={() => toggleDetails(p.id)}
                      onTest={() => tryOne(p.id, p.strategy)}
                      onApply={() => apply(p.strategy)}
                      onApplyStubborn={() => applyStubborn(p.strategy)}
                    />
                  )
                })}
              </List>
              {(applying || applyingStubborn || tryingKey) && <LinearProgress />}
            </Stack>
          )}

          {/* TAB 2: Deep Scan */}
          {subTab === 'deep' && (
            <Stack spacing={2}>
              <Typography variant="body2" color="text.secondary">
                Exhaustive scan for rare ISPs where quick presets fail. Starting a Deep Scan pauses bypass for ~15–20 min per site; benchmarking existing results has zero disruption.
              </Typography>

              {ds?.running ? (
                <Stack spacing={1.5}>
                  <Alert
                    severity="warning"
                    action={
                      <Button color="inherit" size="small" startIcon={<CancelIcon />} onClick={cancelDeepScan}>
                        Cancel
                      </Button>
                    }
                  >
                    Deep scanning {ds.domains}. Bypass is paused and will restore automatically when done.
                  </Alert>
                  <LinearProgress />
                  <Box>
                    <Button size="small" onClick={() => setShowDeepLog((v) => !v)}>
                      {showDeepLog ? 'Hide live output' : 'Show live output'}
                    </Button>
                  </Box>
                  <Collapse in={showDeepLog}>
                    <LogBox lines={ds.logTail || []} height={240} />
                  </Collapse>
                </Stack>
              ) : (
                <Stack spacing={2}>
                  <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', gap: 1.5 }} useFlexGap>
                    <Tip title="Starts an exhaustive blockcheck2 scan (pauses your bypass for ~15–20 min per site).">
                      <Box component="span" sx={{ display: 'inline-flex' }}>
                        <Button
                          variant="outlined"
                          color="warning"
                          startIcon={<SearchIcon />}
                          onClick={() => setConfirmDeep(true)}
                          disabled={!domains.trim() || scanBusy}
                        >
                          Start Deep Scan
                        </Button>
                      </Box>
                    </Tip>
                    {!!ds?.candidates?.length && (db?.running ? (
                      <Button variant="outlined" color="error" startIcon={<CancelIcon />} onClick={cancelDeepBench}>
                        Cancel benchmark
                      </Button>
                    ) : (
                      <Tip title="Safely measures speed and CDN safety for every Deep Scan candidate without interrupting traffic.">
                        <Box component="span" sx={{ display: 'inline-flex' }}>
                          <Button
                            variant="contained"
                            startIcon={<BoltIcon />}
                            onClick={startDeepBench}
                            disabled={scanBusy || (!domains.trim() && !ds?.domains)}
                          >
                            Benchmark all (no disruption)
                          </Button>
                        </Box>
                      </Tip>
                    ))}
                    {hasDeepResults && !db?.running && (
                      <Tip title="Wipes saved Deep Scan candidates and benchmark timings for a fresh scan.">
                        <Box component="span" sx={{ display: 'inline-flex', ml: { sm: 'auto' } }}>
                          <Button
                            variant="outlined"
                            color="inherit"
                            startIcon={<DeleteIcon />}
                            onClick={() => setConfirmClearDeep(true)}
                            disabled={scanBusy || clearingDeep}
                          >
                            Clear all
                          </Button>
                        </Box>
                      </Tip>
                    )}
                  </Stack>

                  {db?.running && (
                    <Box>
                      <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.75 }}>
                        <Typography variant="body2" color="text.secondary">
                          {db.currentName || 'Preparing isolated benchmark…'}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {Math.min(db.step + 1, db.total)} / {db.total}
                        </Typography>
                      </Stack>
                      <LinearProgress variant="determinate" value={deepProgressPct} />
                    </Box>
                  )}

                  {db?.error && <Alert severity="error">{db.error}</Alert>}

                  <BaselineSummary
                    baseline={db?.baseline}
                    baselineSanity={db?.baselineSanity}
                    baseCdnAvg={deepBaseCdnAvg}
                  />

                  {db?.finished && !db.running && !!ds?.candidates?.length && (
                    <Typography variant="caption" color="text.secondary">
                      Last benchmark: {new Date(db.finished).toLocaleString()} · {db.domains}
                    </Typography>
                  )}

                  {!deepRows.length ? (
                    <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                      No Deep Scan candidates yet. Run Quick Finder first, or start a Deep Scan above for stubborn ISPs.
                    </Typography>
                  ) : (
                    <List disablePadding>
                      {deepRows.map(({ c, key, liveRes }) => {
                        const isCurrent = c.strategy === current
                        const isCurrentStubborn = !!stubbornStrat && c.strategy.trim() === stubbornStrat.trim()
                        const isBest = key === bestDeepKey
                        return (
                          <StrategyRow
                            key={key}
                            title={describeStrategy(c.strategy)}
                            subtitle={explainStrategy(c.strategy)}
                            strategy={c.strategy}
                            liveRes={liveRes}
                            baseCdnAvg={deepBaseCdnAvg}
                            isBest={isBest}
                            isCurrent={isCurrent}
                            isCurrentStubborn={isCurrentStubborn}
                            showStubbornAction={stubbornCount > 0}
                            detailsOpen={!!openDetails[key]}
                            isTrying={tryingKey === key}
                            isApplying={applying === c.strategy}
                            isApplyingStubborn={applyingStubborn === c.strategy}
                            disableTest={scanBusy || !domains.trim()}
                            disableApply={isCurrent || !!applying || !!applyingStubborn}
                            disableApplyStubborn={isCurrentStubborn || !!applying || !!applyingStubborn}
                            onToggleDetails={() => toggleDetails(key)}
                            onTest={() => tryOne(key, c.strategy)}
                            onApply={() => apply(c.strategy)}
                            onApplyStubborn={() => applyStubborn(c.strategy)}
                          />
                        )
                      })}
                    </List>
                  )}
                </Stack>
              )}
              {(applying || applyingStubborn || tryingKey) && <LinearProgress />}
            </Stack>
          )}

          {/* TAB 3: Custom */}
          {subTab === 'custom' && (
            <Stack spacing={2}>
              <Typography variant="body2" color="text.secondary">
                Paste custom desync flags and test them safely against the sites above without interrupting your running bypass.
              </Typography>
              <TextField
                multiline
                minRows={3}
                fullWidth
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5"
                slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
              />
              {custom.trim() && (
                <Typography variant="body2" color="text.secondary">
                  <strong>{describeStrategy(custom)}</strong> — {explainStrategy(custom)}
                </Typography>
              )}
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap' }} useFlexGap>
                <Tip title="Tests these flags in isolation against the sites above without interrupting traffic.">
                  <Box component="span" sx={{ display: 'inline-flex' }}>
                    <Button
                      variant="outlined"
                      startIcon={<PlayIcon />}
                      disabled={!custom.trim() || scanBusy || !!ds?.running || !domains.trim()}
                      onClick={() => tryOne('__custom__', custom.trim())}
                    >
                      {tryingKey === '__custom__' ? 'Testing…' : 'Test (no disruption)'}
                    </Button>
                  </Box>
                </Tip>
                <Tip title="Saves these flags only for your Stubborn sites list (Main strategy stays unchanged).">
                  <Box component="span" sx={{ display: 'inline-flex' }}>
                    <Button
                      variant="outlined"
                      color="info"
                      disabled={!custom.trim() || !!applying || !!applyingStubborn || !!ds?.running}
                      onClick={() => applyStubborn(custom.trim())}
                    >
                      {applyingStubborn === custom.trim() ? 'Applying…' : 'Apply as Stubborn'}
                    </Button>
                  </Box>
                </Tip>
                <Tip title="Applies these flags as your main strategy and verifies them against your test sites.">
                  <Box component="span" sx={{ display: 'inline-flex' }}>
                    <Button
                      variant="contained"
                      disabled={!custom.trim() || !!applying || !!applyingStubborn || !!ds?.running}
                      onClick={() => apply(custom.trim())}
                    >
                      Apply
                    </Button>
                  </Box>
                </Tip>
              </Stack>

              {customTry && (
                <Box
                  sx={{
                    p: 1.5,
                    borderRadius: 1.5,
                    bgcolor: 'action.hover',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 1.25,
                  }}
                >
                  <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }} useFlexGap>
                    {!customTry.error && (
                      <Chip
                        size="small"
                        variant="outlined"
                        color={customTry.passed === customTry.total ? 'success' : customTry.passed > 0 ? 'warning' : 'default'}
                        label={customTry.passed > 0 ? `${customTry.passed}/${customTry.total} · ${customTry.avgMs} ms` : `0/${customTry.total}`}
                      />
                    )}
                    <CdnBadge res={customTry} baseCdnAvg={baseCdnAvg} />
                  </Stack>
                  {customTry.results?.length > 0 && (
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                      <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44 }}>
                        Sites
                      </Typography>
                      <ProbeChips results={customTry.results} />
                    </Stack>
                  )}
                  {customTry.sanity && customTry.sanity.length > 0 && (
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                      <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44 }}>
                        CDN
                      </Typography>
                      <ProbeChips results={customTry.sanity} failColor="error" />
                    </Stack>
                  )}
                  {customTry.breaksNormal && (
                    <Alert severity="warning" sx={{ py: 0.25 }}>
                      Breaks normal site(s): {(customTry.sanity || []).filter((s) => !s.ok).map((s) => s.domain).join(', ') || 'nearby CDN'} — avoid this strategy.
                    </Alert>
                  )}
                </Box>
              )}
              {(applying || applyingStubborn || tryingKey === '__custom__') && <LinearProgress />}
            </Stack>
          )}
        </Box>
      </Paper>

      {/* Deep scan confirmation */}
      <Dialog open={confirmDeep} onClose={() => setConfirmDeep(false)}>
        <DialogTitle>Start an exhaustive Deep Scan?</DialogTitle>
        <DialogContent>
          <Typography>
            Deep Scan pauses the DPI bypass for the whole network while it runs, roughly{' '}
            {Math.max(1, domains.trim().split(/\s+/).length) * 15}–{Math.max(1, domains.trim().split(/\s+/).length) * 20} minutes.
            Use <strong>Quick Finder</strong> first if you want zero disruption.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDeep(false)}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={startDeepScan}>
            Start Deep Scan
          </Button>
        </DialogActions>
      </Dialog>

      {/* Clear deep scan confirmation */}
      <Dialog open={confirmClearDeep} onClose={() => setConfirmClearDeep(false)}>
        <DialogTitle>Clear Deep Scan results?</DialogTitle>
        <DialogContent>
          <Typography>
            This removes all saved Deep Scan candidates and benchmark timings so you can start a clean scan.
            Your active strategy won't be changed.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmClearDeep(false)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={clearDeepResults}>
            Clear all
          </Button>
        </DialogActions>
      </Dialog>

      {/* Apply verification result */}
      <Dialog open={!!applyResults} onClose={() => setApplyResults(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{allOk ? 'Strategy works' : anyOk ? 'Strategy partly works' : 'Strategy did not work'}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            {applyResults?.res.map((r) => (
              <Stack key={r.domain} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                {r.ok ? <CheckIcon color="success" /> : <ErrorIcon color="error" />}
                <Typography sx={{ flex: 1 }}>{r.domain}</Typography>
                <Typography color="text.secondary">{r.ok ? `HTTP ${r.code}` : 'no response'}</Typography>
              </Stack>
            ))}
          </Stack>
          {!allOk && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              You can keep it or go back to the strategy you had before.
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="warning" onClick={revert}>
            Restore previous
          </Button>
          <Button variant="contained" onClick={() => setApplyResults(null)}>
            Keep
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
