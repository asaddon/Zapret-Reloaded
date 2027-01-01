import { useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Card, CardContent, Chip, Collapse, FormControlLabel, Grid, LinearProgress,
  Paper, Stack, Switch, Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  Tabs, TextField, Tooltip, Typography,
} from '@mui/material'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyRounded'
import BoltIcon from '@mui/icons-material/BoltRounded'
import SearchIcon from '@mui/icons-material/SearchRounded'
import CheckCircleIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineRounded'
import AddIcon from '@mui/icons-material/AddRounded'
import ExpandMoreIcon from '@mui/icons-material/ExpandMoreRounded'
import ExpandLessIcon from '@mui/icons-material/ExpandLessRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, DetectorState, DiagResult, SiteDetectResult } from '../api'
import { HelpTip, Mono, Section, Tip, toast } from '../components'

const SAMPLE = 'pornhub.com paradisehill.cc xvideos.com google.com cloudflare.com github.com'

function outcomeMeta(o: SiteDetectResult['outcome']): { label: string; color: 'success' | 'info' | 'error' | 'warning' | 'default' } {
  switch (o) {
    case 'works':
      return { label: 'Works', color: 'success' }
    case 'fixed':
      return { label: 'Fixed by Zapret', color: 'info' }
    case 'blocked':
      return { label: 'Still blocked', color: 'error' }
    case 'broken':
      return { label: 'Broken by Zapret', color: 'warning' }
    case 'fake_dns':
      return { label: 'Fake DNS', color: 'warning' }
    case 'site_error':
      return { label: 'Site error', color: 'default' }
    default:
      return { label: 'Error', color: 'default' }
  }
}

function verdictSeverity(v: DiagResult['verdict']): 'success' | 'warning' | 'error' | 'info' {
  switch (v) {
    case 'works':
      return 'success'
    case 'dpi_block':
    case 'ip_block':
      return 'error'
    case 'dns_issue':
    case 'site_block':
      return 'warning'
    default:
      return 'info'
  }
}

function dnsStatusMeta(st: DiagResult['dnsStatus']): { label: string; color: 'success' | 'warning' | 'error' | 'info' } {
  switch (st) {
    case 'ok':
      return { label: 'Matches DoH', color: 'success' }
    case 'differs':
      return { label: 'Differs (CDN / rewrite)', color: 'info' }
    case 'hijacked':
      return { label: 'DNS Hijack / Stub IP', color: 'error' }
    case 'missing_local':
      return { label: 'Local DNS empty', color: 'warning' }
    case 'nxdomain':
      return { label: 'NXDOMAIN', color: 'error' }
  }
}

function profileMeta(p: DiagResult['profile']): { label: string; color: 'primary' | 'info' | 'warning' | 'default' } {
  switch (p) {
    case 'main':
      return { label: 'Main profile', color: 'primary' }
    case 'stubborn':
      return { label: 'Stubborn profile', color: 'info' }
    case 'excluded':
      return { label: 'Excluded', color: 'warning' }
    default:
      return { label: 'Zapret stopped', color: 'default' }
  }
}

export default function Detector() {
  const qc = useQueryClient()
  const [subTab, setSubTab] = useState(0)

  // Batch Detector state
  const det = useQuery({
    queryKey: ['detector'],
    queryFn: () => api<DetectorState>('/detector'),
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  })
  const stub = useQuery({
    queryKey: ['stubborn'],
    queryFn: () => api<{ content: string }>('/stubborn'),
  })

  const [domains, setDomains] = useState('')
  const domInit = useRef(false)
  const [checkDns, setCheckDns] = useState(true)
  const [tryTls12, setTryTls12] = useState(true)

  // Deep Site Diagnostic state
  const [diagInput, setDiagInput] = useState('')
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagError, setDiagError] = useState('')
  const [diagRes, setDiagRes] = useState<DiagResult | null>(null)
  const [showRaw, setShowRaw] = useState(false)
  const [addingStub, setAddingStub] = useState(false)

  useEffect(() => {
    const prefill = sessionStorage.getItem('zr-diagnose-domain')
    if (prefill) {
      sessionStorage.removeItem('zr-diagnose-domain')
      runDiagnose(prefill)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (domInit.current || !det.data) return
    domInit.current = true
    setDomains(det.data.domains || SAMPLE)
    if (det.data.results?.length) {
      setCheckDns(det.data.checkDns)
      setTryTls12(det.data.tryTls12)
    }
  }, [det.data])

  const runBatch = async () => {
    try {
      await api('/detector', 'POST', { domains, checkDns, tryTls12 })
      toast('DPI Detector started', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['detector'] })
  }

  const stopBatch = async () => {
    try {
      await api('/detector', 'DELETE')
      toast('Stopping detector…', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ['detector'] }), 600)
  }

  const stubbornEntries = (stub.data?.content || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))

  const fillStubborn = () => {
    if (!stubbornEntries.length) return
    setDomains(stubbornEntries.join(' '))
  }

  const runDiagnose = async (target?: string) => {
    const dom = (target ?? diagInput).trim()
    if (!dom) return
    setSubTab(1)
    setDiagInput(dom)
    setDiagBusy(true)
    setDiagError('')
    setDiagRes(null)
    setShowRaw(false)
    try {
      const r = await api<DiagResult>('/diagnose', 'POST', { domain: dom })
      setDiagRes(r)
    } catch (e: any) {
      setDiagError(e.message)
      toast(e.message, 'error')
    } finally {
      setDiagBusy(false)
    }
  }

  const addToStubborn = async (domain: string) => {
    setAddingStub(true)
    try {
      const r = await api<{ added: boolean }>('/traffic/list', 'POST', { domain, list: 'stubborn' })
      toast(r.added ? `Added ${domain} to Stubborn sites` : `${domain} is already in Stubborn sites`, r.added ? 'success' : 'info')
      qc.invalidateQueries({ queryKey: ['status'] })
      qc.invalidateQueries({ queryKey: ['stubborn'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setAddingStub(false)
    }
  }

  const copyText = async (txt: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(txt)
      toast(msg)
    } catch {
      toast('Could not copy to clipboard', 'error')
    }
  }

  const openInQuickFinder = (doms: string[]) => {
    sessionStorage.setItem('zr-prefill-domains', doms.join(' '))
    window.location.hash = 'strategy'
  }

  const d = det.data
  const results = d?.results || []
  const sum = d?.summary || {}
  const stillBlocked = results.filter((r) => r.outcome === 'blocked').map((r) => r.domain)

  const copyBatchReport = () => {
    const lines = [
      'Zapret-Reloaded DPI Detector Report',
      `Date: ${d?.finished ? new Date(d.finished).toLocaleString() : new Date().toLocaleString()}`,
      `Summary: works=${sum.works || 0} fixed=${sum.fixed || 0} blocked=${sum.blocked || 0} broken=${sum.broken || 0} fake_dns=${sum.fake_dns || 0}`,
      '',
      ...results.map((r) => {
        const dir = r.direct.ok ? `OK(${r.direct.code},${r.direct.ms}ms)` : `FAIL(${r.direct.error || 'blocked'})`
        const thr = r.through.ok ? `OK(${r.through.code},${r.through.ms}ms)` : `FAIL(${r.through.error || 'blocked'})`
        return `${r.domain} | ${r.outcome} | direct=${dir} | zapret=${thr} | ${r.reason}`
      }),
    ]
    copyText(lines.join('\n'), 'Report copied to clipboard')
  }

  const pct = d?.total ? Math.min(100, Math.round((d.step / d.total) * 100)) : 0

  return (
    <Stack spacing={2.5}>
      <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Tabs value={subTab} onChange={(_, v) => setSubTab(v)} variant="scrollable">
          <Tab label={<Tip title="Test up to 20 sites side-by-side (Direct vs Zapret-Reloaded) with DNS checks."><span>Batch Detector</span></Tip>} />
          <Tab label={<Tip title="Inspect one site step-by-step: DNS, per-IP TCP 443, TLS timing, redirects, and Cloudflare IPs."><span>Deep Diagnostic</span></Tip>} />
        </Tabs>
      </Box>

      {subTab === 0 && (
        <Stack spacing={2.5}>
          <Section
            title="Batch Detector"
            subtitle="Compares up to 20 sites directly (bypassing Zapret-Reloaded) vs through Zapret-Reloaded, and checks DNS integrity against DoH."
          >
            <Stack spacing={2}>
              <TextField
                label="Sites or URLs to check (space separated, max 20)"
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                fullWidth
                size="small"
                multiline
                minRows={2}
                maxRows={4}
                disabled={!!d?.running}
                placeholder={SAMPLE}
              />
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.5}
                sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between', flexWrap: 'wrap' }}
                useFlexGap
              >
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }} useFlexGap>
                  <Tip title="Fills a mix of commonly blocked and normal control sites.">
                    <Box component="span" sx={{ display: 'inline-flex' }}>
                      <Button size="small" variant="text" onClick={() => setDomains(SAMPLE)} disabled={!!d?.running}>
                        Fill sample
                      </Button>
                    </Box>
                  </Tip>
                  {stubbornEntries.length > 0 && (
                    <Tip title="Loads all domains from your Stubborn sites list.">
                      <Box component="span" sx={{ display: 'inline-flex' }}>
                        <Button size="small" variant="text" onClick={fillStubborn} disabled={!!d?.running}>
                          From Stubborn
                        </Button>
                      </Box>
                    </Tip>
                  )}
                  <FormControlLabel
                    control={<Switch size="small" checked={checkDns} onChange={(e) => setCheckDns(e.target.checked)} disabled={!!d?.running} />}
                    label={
                      <Typography variant="body2" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                        Check DNS
                        <HelpTip title="Compares your router's DNS answers against public DoH (1.1.1.1 / Google) to detect fake or poisoned DNS replies." />
                      </Typography>
                    }
                  />
                  <FormControlLabel
                    control={<Switch size="small" checked={tryTls12} onChange={(e) => setTryTls12(e.target.checked)} disabled={!!d?.running} />}
                    label={
                      <Typography variant="body2" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                        Try TLS 1.2
                        <HelpTip title="Automatically retries with TLS 1.2 when TLS 1.3 resets or fails — useful for strict older servers." />
                      </Typography>
                    }
                  />
                </Stack>
                {d?.running ? (
                  <Button variant="outlined" color="error" startIcon={<CancelIcon />} onClick={stopBatch}>
                    Stop
                  </Button>
                ) : (
                  <Tip title="Tests each site through Zapret-Reloaded and directly (bypassing Zapret) to see what your ISP blocks.">
                    <Box component="span" sx={{ display: 'inline-flex' }}>
                      <Button variant="contained" startIcon={<PlayIcon />} onClick={runBatch} disabled={!domains.trim()}>
                        Run Detector
                      </Button>
                    </Box>
                  </Tip>
                )}
              </Stack>

              {d?.running && (
                <Box>
                  <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.75 }}>
                    <Typography variant="body2" color="text.secondary">
                      Probing {d.current}…
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {d.step} / {d.total}
                    </Typography>
                  </Stack>
                  <LinearProgress variant="determinate" value={pct} />
                </Box>
              )}
              {d?.error && <Alert severity="error">{d.error}</Alert>}
            </Stack>
          </Section>

          {!!results.length && (
            <>
              <Grid container spacing={2}>
                {[
                  { label: 'Works', val: sum.works || 0, color: 'success.main', tip: 'Reachable both directly and through Zapret-Reloaded (not blocked by your ISP).' },
                  { label: 'Fixed by Zapret', val: sum.fixed || 0, color: 'info.main', tip: 'Blocked directly by your ISP, but unblocked by Zapret-Reloaded.' },
                  { label: 'Still blocked', val: sum.blocked || 0, color: 'error.main', tip: 'Failed both directly and through Zapret-Reloaded — try Quick Finder or Stubborn sites.' },
                  { label: 'Broken / DNS', val: (sum.broken || 0) + (sum.fake_dns || 0), color: 'warning.main', tip: 'Either works directly but failed through Zapret, or router DNS returned a fake/stub IP.' },
                ].map((s) => (
                  <Grid key={s.label} size={{ xs: 6, md: 3 }}>
                    <Card variant="outlined">
                      <CardContent sx={{ py: 2 }}>
                        <Typography variant="overline" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                          {s.label}
                          <HelpTip title={s.tip} />
                        </Typography>
                        <Typography variant="h4" sx={{ fontWeight: 700, color: s.val > 0 ? s.color : 'text.primary', fontVariantNumeric: 'tabular-nums' }}>
                          {s.val}
                        </Typography>
                      </CardContent>
                    </Card>
                  </Grid>
                ))}
              </Grid>

              <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1.5}
                  sx={{ p: 2, borderBottom: 1, borderColor: 'divider', alignItems: { sm: 'center' }, justifyContent: 'space-between' }}
                >
                  <Box>
                    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                      Results
                    </Typography>
                    {d?.finished && (
                      <Typography variant="caption" color="text.secondary">
                        Completed {new Date(d.finished).toLocaleString()}
                      </Typography>
                    )}
                  </Box>
                  <Stack direction="row" spacing={1}>
                    {stillBlocked.length > 0 && (
                      <Tip title="Opens Strategy Quick Finder with the still-blocked sites pre-filled.">
                        <Button size="small" variant="contained" startIcon={<BoltIcon />} onClick={() => openInQuickFinder(stillBlocked)}>
                          Fix {stillBlocked.length} in Quick Finder
                        </Button>
                      </Tip>
                    )}
                    <Tip title="Copies a plain-text summary of all results to your clipboard.">
                      <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={copyBatchReport}>
                        Copy report
                      </Button>
                    </Tip>
                  </Stack>
                </Stack>
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Site</TableCell>
                        <TableCell>
                          Direct
                          <HelpTip title="Tested directly from the router, bypassing Zapret-Reloaded." />
                        </TableCell>
                        <TableCell>
                          Through Zapret
                          <HelpTip title="Tested through your active Zapret-Reloaded strategy (and Stubborn profile if listed)." />
                        </TableCell>
                        <TableCell>
                          Outcome
                          <HelpTip title="Combined verdict comparing Direct vs Through Zapret and DNS integrity." />
                        </TableCell>
                        <TableCell>What happened</TableCell>
                        <TableCell align="right">Details</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {results.map((r) => {
                        const meta = outcomeMeta(r.outcome)
                        return (
                          <TableRow key={r.domain} hover>
                            <TableCell sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{r.domain}</TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap' }}>
                              {r.direct.ok ? (
                                <Chip size="small" variant="outlined" color="success" label={`OK · ${r.direct.ms}ms${r.direct.tlsVersion ? ` · TLS ${r.direct.tlsVersion}` : ''}`} />
                              ) : (
                                <Chip size="small" variant="outlined" color="error" label={r.blockType || r.direct.error || 'blocked'} />
                              )}
                            </TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap' }}>
                              {r.through.ok ? (
                                <Chip size="small" variant="outlined" color="success" label={`HTTP ${r.through.code} · ${r.through.ms}ms${r.through.tlsVersion ? ` · TLS ${r.through.tlsVersion}` : ''}`} />
                              ) : (
                                <Chip size="small" variant="outlined" color="error" label={r.through.error || 'blocked'} />
                              )}
                            </TableCell>
                            <TableCell>
                              <Chip size="small" color={meta.color} label={meta.label} />
                            </TableCell>
                            <TableCell>
                              <Typography variant="body2">{r.reason}</Typography>
                              {r.fakeDns && (
                                <Tooltip title="Router DNS differed from DoH">
                                  <Typography variant="caption" color="warning.main" sx={{ display: 'block' }}>
                                    Local: {(r.localIps || []).join(', ') || 'none'} · DoH: {(r.dohIps || []).join(', ')}
                                  </Typography>
                                </Tooltip>
                              )}
                            </TableCell>
                            <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                              <Tip title="Runs a full DNS, TCP, TLS, and redirect diagnostic for this site.">
                                <Button size="small" startIcon={<SearchIcon />} onClick={() => runDiagnose(r.domain)}>
                                  Diagnose
                                </Button>
                              </Tip>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Paper>
            </>
          )}
        </Stack>
      )}

      {subTab === 1 && (
        <Stack spacing={2.5}>
          <Section
            title="Deep Site Diagnostic"
            subtitle="Inspect one site step-by-step: local DNS vs DoH, per-IP TCP 443 reachability, TLS handshake timing, Cloudflare challenges, and alternate Cloudflare edge IPs."
          >
            <Stack
              component="form"
              onSubmit={(e) => {
                e.preventDefault()
                runDiagnose()
              }}
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1.5}
            >
              <TextField
                size="small"
                label="Domain or URL"
                placeholder="example.com or https://example.com"
                value={diagInput}
                onChange={(e) => setDiagInput(e.target.value)}
                disabled={diagBusy}
                fullWidth
              />
              <Tip title="Runs DNS, TCP 443, TLS handshake, redirect, and Cloudflare edge checks for this site.">
                <Box component="span" sx={{ display: 'inline-flex' }}>
                  <Button
                    type="submit"
                    variant="contained"
                    startIcon={<SearchIcon />}
                    disabled={diagBusy || !diagInput.trim()}
                    sx={{ px: 3, whiteSpace: 'nowrap' }}
                  >
                    {diagBusy ? 'Checking…' : 'Diagnose'}
                  </Button>
                </Box>
              </Tip>
            </Stack>

            {diagBusy && (
              <Box sx={{ mt: 2 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
                  Checking DNS, TCP port 443, and TLS handshake…
                </Typography>
                <LinearProgress />
              </Box>
            )}
            {diagError && <Alert severity="error" sx={{ mt: 2 }}>{diagError}</Alert>}
          </Section>

          {diagRes && (
            <>
              {/* Verdict Banner */}
              <Paper
                variant="outlined"
                sx={{
                  p: 2.5,
                  borderLeft: 4,
                  borderLeftColor: `${verdictSeverity(diagRes.verdict)}.main`,
                }}
              >
                <Stack spacing={1.5}>
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1.5}
                    sx={{ alignItems: { sm: 'flex-start' }, justifyContent: 'space-between' }}
                  >
                    <Box>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }} useFlexGap>
                        <Typography variant="h6" sx={{ fontWeight: 700 }}>
                          {diagRes.verdictTitle}
                        </Typography>
                        <Chip size="small" variant="outlined" color={profileMeta(diagRes.profile).color} label={profileMeta(diagRes.profile).label} />
                        {diagRes.cloudflare && <Chip size="small" variant="outlined" label="Cloudflare" />}
                      </Stack>
                      <Typography variant="body2" color="text.secondary">
                        {diagRes.verdictDetail}
                      </Typography>
                    </Box>

                    <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', flexShrink: 0 }} useFlexGap>
                      {diagRes.verdict === 'dpi_block' && (
                        <>
                          <Tip title="Opens Strategy Quick Finder pre-filled with this site.">
                            <Button size="small" variant="contained" startIcon={<BoltIcon />} onClick={() => openInQuickFinder([diagRes.domain])}>
                              Quick Finder
                            </Button>
                          </Tip>
                          {diagRes.profile !== 'stubborn' && (
                            <Tip title="Adds this site to Stubborn sites so it uses the heavier window-shrink strategy.">
                              <Box component="span" sx={{ display: 'inline-flex' }}>
                                <Button size="small" variant="outlined" startIcon={<AddIcon />} disabled={addingStub} onClick={() => addToStubborn(diagRes.domain)}>
                                  Stubborn
                                </Button>
                              </Box>
                            </Tip>
                          )}
                        </>
                      )}
                      <Tip title="Copies the full technical diagnostic summary to your clipboard.">
                        <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={() => copyText(diagRes.rawSummary, 'Diagnostic report copied')}>
                          Copy report
                        </Button>
                      </Tip>
                    </Stack>
                  </Stack>

                  {(diagRes.hints || []).length > 0 && (
                    <Box
                      sx={{
                        p: 1.5,
                        borderRadius: 1.5,
                        bgcolor: 'action.hover',
                      }}
                    >
                      <Typography variant="caption" sx={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                        What to try next
                      </Typography>
                      <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.25 }}>
                        {diagRes.hints.map((h, i) => (
                          <Typography key={i} component="li" variant="body2" sx={{ mt: 0.25 }}>
                            {h}
                          </Typography>
                        ))}
                      </Box>
                    </Box>
                  )}
                </Stack>
              </Paper>

              {/* 3-Column Breakdown */}
              <Grid container spacing={2}>
                {/* 1. DNS */}
                <Grid size={{ xs: 12, md: 4 }}>
                  <Card variant="outlined" sx={{ height: '100%' }}>
                    <CardContent>
                      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 1.5 }}>
                        <Typography variant="subtitle2" sx={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center' }}>
                          1. DNS Resolution
                          <HelpTip title="Compares your router's local DNS reply against encrypted public DoH (1.1.1.1 / Google)." />
                        </Typography>
                        <Chip size="small" color={dnsStatusMeta(diagRes.dnsStatus).color} label={dnsStatusMeta(diagRes.dnsStatus).label} />
                      </Stack>
                      <Stack spacing={1.25}>
                        <Box>
                          <Typography variant="caption" color="text.secondary">
                            Router DNS (local)
                          </Typography>
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                            {(diagRes.localIps || []).length ? diagRes.localIps.join(', ') : '(no answer)'}
                          </Typography>
                        </Box>
                        <Box>
                          <Typography variant="caption" color="text.secondary">
                            Public DoH (1.1.1.1 / Google)
                          </Typography>
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                            {(diagRes.dohIps || []).length ? diagRes.dohIps.join(', ') : '(no answer)'}
                          </Typography>
                        </Box>
                      </Stack>
                    </CardContent>
                  </Card>
                </Grid>

                {/* 2. TCP 443 */}
                <Grid size={{ xs: 12, md: 4 }}>
                  <Card variant="outlined" sx={{ height: '100%' }}>
                    <CardContent>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5, display: 'inline-flex', alignItems: 'center' }}>
                        2. TCP Port 443
                        <HelpTip title="Tests whether each resolved IP accepts a raw TCP handshake on port 443 (detects IP-level blocks)." />
                      </Typography>
                      {(diagRes.ips || []).length === 0 ? (
                        <Typography variant="body2" color="text.secondary">
                          No IPs available to test.
                        </Typography>
                      ) : (
                        <Stack spacing={0.75}>
                          {diagRes.ips.map((ip) => (
                            <Stack key={ip.ip} direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                                {ip.ip}
                              </Typography>
                              <Chip
                                size="small"
                                variant="outlined"
                                icon={ip.tcpOk ? <CheckCircleIcon /> : <ErrorOutlineIcon />}
                                color={ip.tcpOk ? 'success' : 'error'}
                                label={ip.tcpOk ? `${ip.connectMs} ms` : ip.error || 'SYN dropped'}
                              />
                            </Stack>
                          ))}
                        </Stack>
                      )}
                    </CardContent>
                  </Card>
                </Grid>

                {/* 3. HTTPS & TLS */}
                <Grid size={{ xs: 12, md: 4 }}>
                  <Card variant="outlined" sx={{ height: '100%' }}>
                    <CardContent>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5, display: 'inline-flex', alignItems: 'center' }}>
                        3. HTTPS & TLS
                        <HelpTip title="Measures TLS handshake timing, follows redirects to the final landing page, and detects Cloudflare challenges." />
                      </Typography>
                      {!diagRes.https ? (
                        <Typography variant="body2" color="text.secondary">
                          Skipped (no IP accepted TCP 443).
                        </Typography>
                      ) : (
                        <Stack spacing={1}>
                          <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }} useFlexGap>
                            {diagRes.https.ok ? (
                              <Chip size="small" color="success" label={`HTTP ${diagRes.https.httpCode}`} />
                            ) : (
                              <Chip size="small" color="error" label={diagRes.https.error || 'Failed'} />
                            )}
                            {diagRes.https.tlsVersion && <Chip size="small" variant="outlined" label={`TLS ${diagRes.https.tlsVersion}`} />}
                            {diagRes.https.cfChallenge && <Chip size="small" color="warning" label="CF Challenge" />}
                          </Stack>

                          <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                            Connect: <strong>{diagRes.https.connectMs}ms</strong> · TLS: <strong>{diagRes.https.tlsMs}ms</strong> · Total: <strong>{diagRes.https.totalMs}ms</strong>
                          </Typography>

                          {diagRes.https.server && (
                            <Typography variant="body2" color="text.secondary">
                              Server: <strong>{diagRes.https.server}</strong>
                            </Typography>
                          )}

                          {diagRes.https.location && (
                            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                              Final URL: <strong>{diagRes.https.location}</strong>
                            </Typography>
                          )}

                          {diagRes.https.title && (
                            <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                              Title: <em>{diagRes.https.title}</em>
                            </Typography>
                          )}

                          {diagRes.https.tls12Ok !== undefined && (
                            <Chip
                              size="small"
                              variant="outlined"
                              color={diagRes.https.tls12Ok ? 'success' : 'error'}
                              label={
                                diagRes.https.tls12Ok
                                  ? `TLS 1.2 worked · HTTP ${diagRes.https.tls12Code} (${diagRes.https.tls12Ms}ms)`
                                  : 'TLS 1.2 retry also failed'
                              }
                            />
                          )}
                        </Stack>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              {/* Alternate Cloudflare Edge IPs */}
              {(diagRes.cfCandidates || []).length > 0 && (
                <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
                  <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>
                    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                      Working alternate Cloudflare IPs
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      In AdGuard Home go to <strong>Filters → DNS rewrites</strong> and add <code>{diagRes.domain}</code> → one of the IPs below.
                    </Typography>
                  </Box>
                  <TableContainer>
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>IP Address</TableCell>
                          <TableCell>HTTP</TableCell>
                          <TableCell>Latency</TableCell>
                          <TableCell>Page Title</TableCell>
                          <TableCell align="right">Copy</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {diagRes.cfCandidates.map((c) => (
                          <TableRow key={c.ip} hover>
                            <TableCell sx={{ fontFamily: 'monospace', fontWeight: 600 }}>{c.ip}</TableCell>
                            <TableCell>
                              <Chip size="small" color="success" variant="outlined" label={`${c.httpCode}`} />
                            </TableCell>
                            <TableCell sx={{ fontVariantNumeric: 'tabular-nums' }}>{c.ms} ms</TableCell>
                            <TableCell>{c.title || '—'}</TableCell>
                            <TableCell align="right">
                              <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => copyText(c.ip, `Copied ${c.ip}`)}>
                                Copy IP
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </Paper>
              )}

              {/* Collapsible raw technical summary */}
              <Box>
                <Button
                  size="small"
                  color="inherit"
                  endIcon={showRaw ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                  onClick={() => setShowRaw((v) => !v)}
                >
                  {showRaw ? 'Hide technical summary' : 'Show technical summary'}
                </Button>
                <Collapse in={showRaw}>
                  <Box sx={{ mt: 1 }}>
                    <Mono>{diagRes.rawSummary}</Mono>
                  </Box>
                </Collapse>
              </Box>
            </>
          )}
        </Stack>
      )}
    </Stack>
  )
}
