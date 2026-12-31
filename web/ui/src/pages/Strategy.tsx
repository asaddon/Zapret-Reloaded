import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, Collapse, Dialog, DialogActions,
  DialogContent, DialogTitle, LinearProgress, List, ListItem, Stack, TextField, Tooltip, Typography,
} from '@mui/material'
import BoltIcon from '@mui/icons-material/BoltRounded'
import SearchIcon from '@mui/icons-material/TravelExploreRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import CheckIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorIcon from '@mui/icons-material/ErrorRounded'
import ExpandMoreIcon from '@mui/icons-material/ExpandMoreRounded'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import CodeIcon from '@mui/icons-material/CodeRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Candidate, Preset, PresetResult, ProbeResult, QuickScanState, ScanState, SiteResult, Status } from '../api'
import { LogBox, Mono, Section, toast } from '../components'

function describeStrategy(raw: string): string {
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
  if (/blob=0x00000000/.test(raw)) tags.push('zero fake')
  if (/--lua-desync=send/.test(raw)) tags.push('+ extra send')
  const ttl = raw.match(/ip_ttl=(\d+)/)
  if (ttl) tags.push(`TTL ${ttl[1]}`)
  if (/ip_autottl/.test(raw)) tags.push('auto-TTL')
  const base = parts.length ? parts.join(' + ') : 'Custom strategy'
  return tags.length ? `${base} (${tags.join(', ')})` : base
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

export default function Strategy() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status') })
  const presets = useQuery({ queryKey: ['presets'], queryFn: () => api<Preset[]>('/presets'), staleTime: Infinity })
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

  const [domains, setDomains] = useState('')
  const [showCurrentFlags, setShowCurrentFlags] = useState(false)
  const [openFlags, setOpenFlags] = useState<Record<string, boolean>>({})
  const [tryingKey, setTryingKey] = useState<string | null>(null)
  const [tryCache, setTryCache] = useState<Record<string, PresetResult>>({})
  const [applying, setApplying] = useState<string | null>(null)
  const [applyResults, setApplyResults] = useState<{ res: SiteResult[] } | null>(null)

  const [custom, setCustom] = useState('')
  const [customTry, setCustomTry] = useState<PresetResult | null>(null)
  const [confirmDeep, setConfirmDeep] = useState(false)
  const [showDeepLog, setShowDeepLog] = useState(false)
  const [advOpen, setAdvOpen] = useState(false)
  const [advTouched, setAdvTouched] = useState(false)

  const domainsInit = useRef(false)
  useEffect(() => {
    if (domainsInit.current) return
    const d = qs.data?.domains || deep.data?.domains
    if (d) {
      domainsInit.current = true
      setDomains(d)
    }
  }, [qs.data?.domains, deep.data?.domains])

  const current = st.data?.strategy || ''
  const matchedPreset = useMemo(
    () => presets.data?.find((p) => p.strategy === current) || null,
    [presets.data, current],
  )

  const startQuickScan = async () => {
    try {
      setTryCache({})
      await api('/quickscan', 'POST', { domains })
      toast('Quick scan started — your bypass stays active', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['quickscan'] })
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

  const q = qs.data
  const ds = deep.data
  const db = bench.data
  const scanBusy = !!q?.running || !!db?.running || !!tryingKey

  // Build displayed preset rows: ranked scan results if available, plus any presets not yet tested while running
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
  const advancedRows = useMemo(() => presetRows.filter((p) => !!p.advanced), [presetRows])

  const bestPresetId = useMemo(() => {
    const topStd = standardRows.find((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal)?.scan
    const topAdv = advancedRows.find((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal)?.scan
    if (topStd && (!topAdv || topAdv.passed <= topStd.passed)) {
      return topStd.id
    }
    if (topAdv) {
      return topAdv.id
    }
    return null
  }, [standardRows, advancedRows])

  const advWorkedCount = useMemo(
    () => advancedRows.filter((p) => p.scan && p.scan.passed > 0 && !p.scan.breaksNormal).length,
    [advancedRows],
  )
  const advHasResults = useMemo(() => advancedRows.some((p) => !!p.scan), [advancedRows])

  useEffect(() => {
    if (advTouched) return
    const stdAllPassed = standardRows.some(
      (p) => p.scan && !p.scan.breaksNormal && p.scan.total > 0 && p.scan.passed === p.scan.total,
    )
    const advAnyPassed = advWorkedCount > 0
    const activeIsAdvanced = !!matchedPreset?.advanced
    if ((q?.results?.length && !stdAllPassed && advAnyPassed) || activeIsAdvanced) {
      setAdvOpen(true)
    }
  }, [advTouched, standardRows, advWorkedCount, q?.results?.length, matchedPreset?.advanced])

  const blockedBaseline = q?.baseline?.filter((b) => !b.ok) || []
  const openBaseline = q?.baseline?.filter((b) => b.ok) || []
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

  const deepProgressPct = db?.total ? Math.min(100, Math.round((db.step / db.total) * 100)) : 0
  const deepBlockedBaseline = db?.baseline?.filter((b) => !b.ok) || []
  const deepOpenBaseline = db?.baseline?.filter((b) => b.ok) || []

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

  const renderCdnChip = (res?: PresetResult, refBaseCdnAvg = baseCdnAvg) => {
    const s = sanitySummary(res)
    if (!s || !res || res.error) return null
    const delta = refBaseCdnAvg > 0 && s.avgMs > 0 ? s.avgMs - refBaseCdnAvg : 0
    const deltaText =
      refBaseCdnAvg > 0 && s.avgMs > 0 && delta !== 0
        ? ` (${delta > 0 ? '+' : ''}${delta} ms)`
        : ''
    const color = res.breaksNormal
      ? 'error'
      : refBaseCdnAvg > 0 && s.avgMs - refBaseCdnAvg >= 150
        ? 'warning'
        : 'success'
    const label = s.avgMs > 0
      ? `CDN ${s.passed}/${s.total} · ${s.avgMs} ms${deltaText}`
      : `CDN ${s.passed}/${s.total}`
    return <Chip size="small" variant="outlined" color={color} label={label} />
  }

  const renderPresetRow = (p: Preset & { scan?: PresetResult }) => {
    const liveRes = tryCache[p.id] || p.scan
    const isCurrent = p.strategy === current
    const isBest = p.id === bestPresetId && !!p.scan && p.scan.passed > 0 && !p.scan.breaksNormal
    const failedSanity = (liveRes?.sanity || []).filter((s) => !s.ok).map((s) => s.domain)
    const flagsOpen = !!openFlags[p.id]
    const isTrying = tryingKey === p.id
    return (
      <ListItem key={p.id} divider disableGutters sx={{ display: 'block', py: 1.75 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.25 }} useFlexGap>
              <Typography sx={{ fontWeight: 600 }}>{p.name}</Typography>
              {isBest && <Chip size="small" color="success" label="Best" />}
              {isCurrent && <Chip size="small" color="primary" label="Active" />}
              {liveRes?.breaksNormal && <Chip size="small" color="error" label="Breaks normal sites" />}
              {liveRes && !liveRes.error && (
                <Chip
                  size="small"
                  variant="outlined"
                  color={liveRes.passed === liveRes.total ? 'success' : liveRes.passed > 0 ? 'warning' : 'default'}
                  label={
                    liveRes.passed > 0
                      ? `${liveRes.passed}/${liveRes.total} sites · ${liveRes.avgMs} ms`
                      : `0/${liveRes.total} sites`
                  }
                />
              )}
              {renderCdnChip(liveRes)}
            </Stack>
            <Typography variant="body2" color="text.secondary">
              {p.description}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexShrink: 0 }}>
            <Button
              size="small"
              variant="text"
              color="inherit"
              onClick={() => setOpenFlags((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
            >
              {flagsOpen ? 'Hide flags' : 'Flags'}
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<PlayIcon />}
              disabled={scanBusy || !!ds?.running || !domains.trim()}
              onClick={() => tryOne(p.id, p.strategy)}
            >
              {isTrying ? 'Testing…' : 'Test'}
            </Button>
            <Button
              size="small"
              variant={isBest && !isCurrent ? 'contained' : 'outlined'}
              color={liveRes?.breaksNormal ? 'warning' : 'primary'}
              disabled={isCurrent || !!applying || !!ds?.running}
              onClick={() => apply(p.strategy)}
            >
              {applying === p.strategy ? 'Applying…' : isCurrent ? 'Active' : 'Apply'}
            </Button>
          </Stack>
        </Stack>

        {liveRes?.breaksNormal && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            Breaks normal site(s): {failedSanity.join(', ') || 'nearby CDN'} — avoid this strategy.
          </Alert>
        )}

        {liveRes?.error && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {liveRes.error}
          </Alert>
        )}

        {liveRes && !liveRes.error && liveRes.results?.length > 0 && (
          <Box sx={{ mt: 1 }}>
            <ProbeChips results={liveRes.results} />
          </Box>
        )}

        {liveRes && !liveRes.error && liveRes.sanity && liveRes.sanity.length > 0 && (
          <Stack direction="row" spacing={1} sx={{ mt: 0.75, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 32 }}>
              CDN
            </Typography>
            <ProbeChips results={liveRes.sanity} failColor="error" />
          </Stack>
        )}

        <Collapse in={flagsOpen}>
          <Box sx={{ mt: 1 }}>
            <Mono>{p.strategy}</Mono>
          </Box>
        </Collapse>
      </ListItem>
    )
  }
  const progressPct = q?.total ? Math.min(100, Math.round((q.step / q.total) * 100)) : 0
  const allOk = applyResults?.res.every((r) => r.ok)
  const anyOk = applyResults?.res.some((r) => r.ok)

  return (
    <Stack spacing={3}>
      {/* Active Strategy */}
      <Section
        title="Current strategy"
        subtitle={matchedPreset ? matchedPreset.description : 'Using a custom strategy'}
        action={
          <Button size="small" startIcon={<CodeIcon />} onClick={() => setShowCurrentFlags((v) => !v)}>
            {showCurrentFlags ? 'Hide flags' : 'Technical flags'}
          </Button>
        }
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            {matchedPreset ? matchedPreset.name : 'Custom strategy'}
          </Typography>
          <Chip size="small" color="primary" label="Active" />
        </Stack>
        <Collapse in={showCurrentFlags}>
          <Box sx={{ mt: 1.5 }}>
            <Mono>{current || '…'}</Mono>
          </Box>
        </Collapse>
      </Section>

      {/* Zero-Disruption Quick Strategy Finder */}
      <Section
        title="Quick strategy finder"
        subtitle="Tests common strategies in isolation (~30 seconds) without interrupting your active bypass."
        action={<Chip size="small" color="success" variant="outlined" label="Zero disruption" />}
      >
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 2 }}>
          <TextField
            label="Sites to test (space separated)"
            value={domains}
            onChange={(e) => setDomains(e.target.value)}
            fullWidth
            size="small"
            disabled={!!q?.running}
            placeholder="pornhub.com example.com"
          />
          {q?.running ? (
            <Button
              variant="outlined"
              color="error"
              startIcon={<CancelIcon />}
              onClick={cancelQuickScan}
              sx={{ whiteSpace: 'nowrap', px: 3 }}
            >
              Cancel
            </Button>
          ) : (
            <Button
              variant="contained"
              startIcon={<BoltIcon />}
              onClick={startQuickScan}
              disabled={!domains.trim() || scanBusy || !!ds?.running}
              sx={{ whiteSpace: 'nowrap', px: 3 }}
            >
              Quick Scan
            </Button>
          )}
        </Stack>

        {q?.running && (
          <Box sx={{ mb: 2 }}>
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

        {q?.error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {q.error}
          </Alert>
        )}

        {!!q?.baseline?.length && (
          <Alert severity={blockedBaseline.length ? 'info' : 'success'} sx={{ mb: 2 }}>
            {blockedBaseline.length > 0 ? (
              <>
                Without bypass: <strong>{blockedBaseline.map((b) => b.domain).join(', ')}</strong> blocked
                {openBaseline.length > 0 && ` · ${openBaseline.map((b) => b.domain).join(', ')} already reachable`}
                {baseCdnAvg > 0 && ` · CDN baseline ${baseCdnAvg} ms`}.
              </>
            ) : (
              <>
                Without bypass: all tested sites ({openBaseline.map((b) => b.domain).join(', ')}) were already reachable directly
                {baseCdnAvg > 0 && ` · CDN baseline ${baseCdnAvg} ms`}.
              </>
            )}
            {q?.baselineSanity && q.baselineSanity.length > 0 && (
              <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                <Typography variant="caption" color="text.secondary" sx={{ minWidth: 32 }}>
                  CDN
                </Typography>
                <ProbeChips results={q.baselineSanity} failColor="error" />
              </Stack>
            )}
          </Alert>
        )}

        {q?.finished && !q.running && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
            Last quick scan: {new Date(q.finished).toLocaleString()} · {q.domains}
          </Typography>
        )}

        <List disablePadding>
          {standardRows.map(renderPresetRow)}
        </List>

        {advancedRows.length > 0 && (
          <Accordion
            variant="outlined"
            expanded={advOpen}
            onChange={(_, o) => {
              setAdvTouched(true)
              setAdvOpen(o)
            }}
            sx={{ mt: 2, borderRadius: 2, '&:before': { display: 'none' } }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, flex: 1, pr: 1 }} useFlexGap>
                <Box sx={{ flex: 1 }}>
                  <Typography sx={{ fontWeight: 600 }}>Stubborn-site strategies (Advanced)</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Window-shrink and SYN-data presets for strict TLS 1.2 / stateful DPI (may add handshake latency or be rejected by some servers)
                  </Typography>
                </Box>
                {advHasResults && (
                  <Chip
                    size="small"
                    variant="outlined"
                    color={advWorkedCount > 0 ? 'success' : 'default'}
                    label={`${advWorkedCount}/${advancedRows.length} worked`}
                  />
                )}
              </Stack>
            </AccordionSummary>
            <AccordionDetails sx={{ pt: 0 }}>
              <List disablePadding>
                {advancedRows.map(renderPresetRow)}
              </List>
            </AccordionDetails>
          </Accordion>
        )}
        {(applying || tryingKey) && <LinearProgress sx={{ mt: 2 }} />}
      </Section>

      {/* Advanced: Custom strategy + Deep Scan */}
      <Accordion variant="outlined" defaultExpanded={!!ds?.running} sx={{ borderRadius: 2, '&:before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box>
            <Typography sx={{ fontWeight: 600 }}>Advanced</Typography>
            <Typography variant="body2" color="text.secondary">
              Custom desync flags and exhaustive Deep Scan for stubborn sites
            </Typography>
          </Box>
        </AccordionSummary>
        <AccordionDetails>
          <Stack spacing={3}>
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 0.5 }}>
                Custom strategy
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Test your own flags against the sites above without affecting the running bypass.
              </Typography>
              <TextField
                multiline
                minRows={2}
                fullWidth
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5"
                slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
              />
              <Stack direction="row" spacing={1.5} sx={{ mt: 1.5, flexWrap: 'wrap' }} useFlexGap>
                <Button
                  variant="outlined"
                  startIcon={<PlayIcon />}
                  disabled={!custom.trim() || scanBusy || !!ds?.running || !domains.trim()}
                  onClick={() => tryOne('__custom__', custom.trim())}
                >
                  {tryingKey === '__custom__' ? 'Testing…' : 'Test (no disruption)'}
                </Button>
                <Button
                  variant="contained"
                  disabled={!custom.trim() || !!applying || !!ds?.running}
                  onClick={() => apply(custom.trim())}
                >
                  Apply
                </Button>
              </Stack>
              {customTry && (
                <Box sx={{ mt: 1.5 }}>
                  <Stack direction="row" spacing={1} sx={{ mb: 1, flexWrap: 'wrap' }} useFlexGap>
                    {!customTry.error && (
                      <Chip
                        size="small"
                        variant="outlined"
                        color={customTry.passed === customTry.total ? 'success' : customTry.passed > 0 ? 'warning' : 'default'}
                        label={
                          customTry.passed > 0
                            ? `${customTry.passed}/${customTry.total} sites · ${customTry.avgMs} ms`
                            : `0/${customTry.total} sites`
                        }
                      />
                    )}
                    {renderCdnChip(customTry)}
                  </Stack>
                  <ProbeChips results={customTry.results} />
                  {customTry.sanity && customTry.sanity.length > 0 && (
                    <Stack direction="row" spacing={1} sx={{ mt: 0.75, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                      <Typography variant="caption" color="text.secondary" sx={{ minWidth: 32 }}>
                        CDN
                      </Typography>
                      <ProbeChips results={customTry.sanity} failColor="error" />
                    </Stack>
                  )}
                  {customTry.breaksNormal && (
                    <Alert severity="warning" sx={{ mt: 1 }}>
                      Breaks normal site(s): {(customTry.sanity || []).filter((s) => !s.ok).map((s) => s.domain).join(', ') || 'nearby CDN'} — avoid this strategy.
                    </Alert>
                  )}
                </Box>
              )}
            </Box>

            <Box sx={{ pt: 2, borderTop: 1, borderColor: 'divider' }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 600, mb: 0.5 }}>
                Deep Scan (blockcheck2)
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Exhaustive scan for rare ISPs where none of the quick presets work. Unlike Quick Scan, this pauses the bypass for the whole network (about 15–20 min per site).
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
                    <Button
                      variant="outlined"
                      color="warning"
                      startIcon={<SearchIcon />}
                      onClick={() => setConfirmDeep(true)}
                      disabled={!domains.trim() || scanBusy}
                    >
                      Start Deep Scan
                    </Button>
                    {!!ds?.candidates?.length && (db?.running ? (
                      <Button
                        variant="outlined"
                        color="error"
                        startIcon={<CancelIcon />}
                        onClick={cancelDeepBench}
                      >
                        Cancel benchmark
                      </Button>
                    ) : (
                      <Button
                        variant="contained"
                        startIcon={<BoltIcon />}
                        onClick={startDeepBench}
                        disabled={scanBusy || (!domains.trim() && !ds?.domains)}
                      >
                        Benchmark all (no disruption)
                      </Button>
                    ))}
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

                  {db?.error && (
                    <Alert severity="error">{db.error}</Alert>
                  )}

                  {!!db?.baseline?.length && (
                    <Alert severity={deepBlockedBaseline.length ? 'info' : 'success'}>
                      {deepBlockedBaseline.length > 0 ? (
                        <>
                          Without bypass: <strong>{deepBlockedBaseline.map((b) => b.domain).join(', ')}</strong> blocked
                          {deepOpenBaseline.length > 0 && ` · ${deepOpenBaseline.map((b) => b.domain).join(', ')} already reachable`}
                          {deepBaseCdnAvg > 0 && ` · CDN baseline ${deepBaseCdnAvg} ms`}.
                        </>
                      ) : (
                        <>
                          Without bypass: all tested sites ({deepOpenBaseline.map((b) => b.domain).join(', ')}) were already reachable directly
                          {deepBaseCdnAvg > 0 && ` · CDN baseline ${deepBaseCdnAvg} ms`}.
                        </>
                      )}
                      {db?.baselineSanity && db.baselineSanity.length > 0 && (
                        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                          <Typography variant="caption" color="text.secondary" sx={{ minWidth: 32 }}>
                            CDN
                          </Typography>
                          <ProbeChips results={db.baselineSanity} failColor="error" />
                        </Stack>
                      )}
                    </Alert>
                  )}

                  {db?.finished && !db.running && !!ds?.candidates?.length && (
                    <Typography variant="caption" color="text.secondary">
                      Last benchmark: {new Date(db.finished).toLocaleString()} · {db.domains}
                    </Typography>
                  )}

                  {!!deepRows.length && (
                    <List disablePadding>
                      {deepRows.map(({ c, origIdx, key, liveRes }) => {
                        const isCurrent = c.strategy === current
                        const isBest = key === bestDeepKey
                        const isTrying = tryingKey === key
                        const failedSanity = (liveRes?.sanity || []).filter((s) => !s.ok).map((s) => s.domain)
                        return (
                          <ListItem key={key} divider disableGutters sx={{ display: 'block', py: 1.5 }}>
                            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flex: 1, flexWrap: 'wrap' }} useFlexGap>
                                <Typography sx={{ fontWeight: 600 }}>#{origIdx + 1} {describeStrategy(c.strategy)}</Typography>
                                {isBest && <Chip size="small" color="success" label="Best" />}
                                {isCurrent && <Chip size="small" color="primary" label="Active" />}
                                {liveRes?.breaksNormal && <Chip size="small" color="error" label="Breaks normal sites" />}
                                {liveRes && !liveRes.error && (
                                  <Chip
                                    size="small"
                                    variant="outlined"
                                    color={liveRes.passed === liveRes.total ? 'success' : liveRes.passed > 0 ? 'warning' : 'default'}
                                    label={
                                      liveRes.passed > 0
                                        ? `${liveRes.passed}/${liveRes.total} sites · ${liveRes.avgMs} ms`
                                        : `0/${liveRes.total} sites`
                                    }
                                  />
                                )}
                                {renderCdnChip(liveRes, deepBaseCdnAvg)}
                                {c.coverage.map((cv) => (
                                  <Chip key={cv} size="small" label={cv} color={/(\d+)\/\1$/.test(cv) ? 'success' : 'default'} variant="outlined" />
                                ))}
                              </Stack>
                              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexShrink: 0 }}>
                                <Button size="small" color="inherit" onClick={() => setOpenFlags((prev) => ({ ...prev, [key]: !prev[key] }))}>
                                  {openFlags[key] ? 'Hide flags' : 'Flags'}
                                </Button>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  startIcon={<PlayIcon />}
                                  disabled={scanBusy || !domains.trim()}
                                  onClick={() => tryOne(key, c.strategy)}
                                >
                                  {isTrying ? 'Testing…' : 'Test'}
                                </Button>
                                <Button
                                  size="small"
                                  variant={isBest && !isCurrent ? 'contained' : 'outlined'}
                                  color={liveRes?.breaksNormal ? 'warning' : 'primary'}
                                  disabled={isCurrent || !!applying}
                                  onClick={() => apply(c.strategy)}
                                >
                                  {applying === c.strategy ? 'Applying…' : isCurrent ? 'Active' : 'Apply'}
                                </Button>
                              </Stack>
                            </Stack>

                            {liveRes?.breaksNormal && (
                              <Alert severity="warning" sx={{ mt: 1 }}>
                                Breaks normal site(s): {failedSanity.join(', ') || 'nearby CDN'} — avoid this strategy.
                              </Alert>
                            )}

                            {liveRes?.error && (
                              <Alert severity="error" sx={{ mt: 1 }}>
                                {liveRes.error}
                              </Alert>
                            )}

                            {liveRes && !liveRes.error && liveRes.results?.length > 0 && (
                              <Box sx={{ mt: 1 }}>
                                <ProbeChips results={liveRes.results} />
                              </Box>
                            )}

                            {liveRes && !liveRes.error && liveRes.sanity && liveRes.sanity.length > 0 && (
                              <Stack direction="row" spacing={1} sx={{ mt: 0.75, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                                <Typography variant="caption" color="text.secondary" sx={{ minWidth: 32 }}>
                                  CDN
                                </Typography>
                                <ProbeChips results={liveRes.sanity} failColor="error" />
                              </Stack>
                            )}

                            <Collapse in={!!openFlags[key]}>
                              <Box sx={{ mt: 1 }}>
                                <Mono>{c.strategy}</Mono>
                              </Box>
                            </Collapse>
                          </ListItem>
                        )
                      })}
                    </List>
                  )}
                </Stack>
              )}
            </Box>
          </Stack>
        </AccordionDetails>
      </Accordion>

      {/* Deep scan confirmation */}
      <Dialog open={confirmDeep} onClose={() => setConfirmDeep(false)}>
        <DialogTitle>Start an exhaustive Deep Scan?</DialogTitle>
        <DialogContent>
          <Typography>
            Deep Scan pauses the DPI bypass for the whole network while it runs, roughly{' '}
            {Math.max(1, domains.trim().split(/\s+/).length) * 15}–{Math.max(1, domains.trim().split(/\s+/).length) * 20} minutes.
            Use <strong>Quick Scan</strong> above first if you want zero disruption.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDeep(false)}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={startDeepScan}>
            Start Deep Scan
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
