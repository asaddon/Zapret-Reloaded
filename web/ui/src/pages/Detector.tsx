import { useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Card, CardContent, Chip, FormControlLabel, Grid, LinearProgress, Paper,
  Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  Tooltip, Typography,
} from '@mui/material'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyRounded'
import BoltIcon from '@mui/icons-material/BoltRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, DetectorState, SiteDetectResult } from '../api'
import { Section, toast } from '../components'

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

export default function Detector() {
  const qc = useQueryClient()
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

  useEffect(() => {
    if (domInit.current || !det.data) return
    domInit.current = true
    setDomains(det.data.domains || SAMPLE)
    if (det.data.results?.length) {
      setCheckDns(det.data.checkDns)
      setTryTls12(det.data.tryTls12)
    }
  }, [det.data])

  const run = async () => {
    try {
      await api('/detector', 'POST', { domains, checkDns, tryTls12 })
      toast('DPI Detector started', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['detector'] })
  }

  const stop = async () => {
    try {
      await api('/detector', 'DELETE')
      toast('Stopping detector…', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ['detector'] }), 600)
  }

  const fillStubborn = () => {
    const list = (stub.data?.content || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    if (!list.length) return toast('Stubborn sites list is empty', 'info')
    setDomains(list.join(' '))
  }

  const d = det.data
  const results = d?.results || []
  const sum = d?.summary || {}
  const stillBlocked = results.filter((r) => r.outcome === 'blocked').map((r) => r.domain)

  const fixInQuickFinder = () => {
    sessionStorage.setItem('zr-prefill-domains', stillBlocked.join(' '))
    window.location.hash = 'strategy'
  }

  const copyReport = async () => {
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
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      toast('Report copied to clipboard')
    } catch {
      toast('Could not copy report', 'error')
    }
  }

  const pct = d?.total ? Math.min(100, Math.round((d.step / d.total) * 100)) : 0

  return (
    <Stack spacing={2.5}>
      <Section
        title="DPI Detector"
        subtitle="Compares every site directly (bypassing Zapret-Reloaded) vs through Zapret-Reloaded, and checks DNS integrity against DoH."
      >
        <Stack spacing={2}>
          <TextField
            label="Sites to check (space separated, max 20)"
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
              <Button size="small" variant="text" onClick={() => setDomains(SAMPLE)} disabled={!!d?.running}>
                Fill sample
              </Button>
              <Button size="small" variant="text" onClick={fillStubborn} disabled={!!d?.running}>
                From Stubborn
              </Button>
              <FormControlLabel
                control={<Switch size="small" checked={checkDns} onChange={(e) => setCheckDns(e.target.checked)} disabled={!!d?.running} />}
                label={<Typography variant="body2">Check DNS</Typography>}
              />
              <FormControlLabel
                control={<Switch size="small" checked={tryTls12} onChange={(e) => setTryTls12(e.target.checked)} disabled={!!d?.running} />}
                label={<Typography variant="body2">Try TLS 1.2</Typography>}
              />
            </Stack>
            {d?.running ? (
              <Button variant="outlined" color="error" startIcon={<CancelIcon />} onClick={stop}>
                Stop
              </Button>
            ) : (
              <Button variant="contained" startIcon={<PlayIcon />} onClick={run} disabled={!domains.trim()}>
                Run Detector
              </Button>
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
              { label: 'Works', val: sum.works || 0, color: 'success.main' },
              { label: 'Fixed by Zapret', val: sum.fixed || 0, color: 'info.main' },
              { label: 'Still blocked', val: sum.blocked || 0, color: 'error.main' },
              { label: 'Broken / DNS', val: (sum.broken || 0) + (sum.fake_dns || 0), color: 'warning.main' },
            ].map((s) => (
              <Grid key={s.label} size={{ xs: 6, md: 3 }}>
                <Card variant="outlined">
                  <CardContent sx={{ py: 2 }}>
                    <Typography variant="overline" color="text.secondary">
                      {s.label}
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
                  <Button size="small" variant="contained" startIcon={<BoltIcon />} onClick={fixInQuickFinder}>
                    Fix {stillBlocked.length} in Quick Finder
                  </Button>
                )}
                <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={copyReport}>
                  Copy report
                </Button>
              </Stack>
            </Stack>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Site</TableCell>
                    <TableCell>Direct</TableCell>
                    <TableCell>Through Zapret</TableCell>
                    <TableCell>Outcome</TableCell>
                    <TableCell>What happened</TableCell>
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
  )
}
