import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, List, ListItem,
  Stack, TextField, Typography,
} from '@mui/material'
import SearchIcon from '@mui/icons-material/TravelExploreRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import CheckIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorIcon from '@mui/icons-material/ErrorRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Candidate, ScanState, SiteResult, Status } from '../api'
import { LogBox, Mono, Section, toast } from '../components'

export default function Strategy() {
  const qc = useQueryClient()
  const scan = useQuery({
    queryKey: ['scan'],
    queryFn: () => api<ScanState>('/scan'),
    refetchInterval: (q) => (q.state.data?.running ? 4000 : false),
  })
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status') })
  const [domains, setDomains] = useState('')
  const [confirmScan, setConfirmScan] = useState(false)
  const [applying, setApplying] = useState<string | null>(null)
  const [results, setResults] = useState<{ strategy: string; res: SiteResult[] } | null>(null)
  const [custom, setCustom] = useState('')

  useEffect(() => {
    if (scan.data && !domains) setDomains(scan.data.domains)
  }, [scan.data, domains])

  const startScan = async () => {
    setConfirmScan(false)
    try {
      await api('/scan', 'POST', { domains })
      toast('Scan started', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries()
  }

  const cancelScan = async () => {
    try {
      await api('/scan', 'DELETE')
      toast('Scan cancelled, Zapret-Reloaded is being restored', 'info')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    setTimeout(() => qc.invalidateQueries(), 2000)
  }

  const apply = async (strategy: string) => {
    setApplying(strategy)
    try {
      const r = await api<{ results: SiteResult[] }>('/strategy/apply', 'POST', { strategy })
      setResults({ strategy, res: r.results })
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
    setResults(null)
    qc.invalidateQueries({ queryKey: ['status'] })
  }

  const s = scan.data
  const current = st.data?.strategy || ''
  const allOk = results?.res.every((r) => r.ok)
  const anyOk = results?.res.some((r) => r.ok)

  return (
    <Stack spacing={3}>
      <Section title="Current strategy" subtitle="Desync options used for every connection">
        <Mono>{current || '…'}</Mono>
      </Section>

      <Section
        title="Find the best strategy"
        subtitle="Scans sites your ISP blocks and ranks what works. The bypass is OFF while it runs (about 15–20 min per site)."
      >
        {s?.running ? (
          <Stack spacing={2}>
            <Alert
              severity="info"
              action={
                <Button color="inherit" size="small" startIcon={<CancelIcon />} onClick={cancelScan}>
                  Cancel
                </Button>
              }
            >
              Scanning {s.domains}. You can close this page; it keeps running and restores Zapret-Reloaded when done.
            </Alert>
            <LinearProgress />
            <LogBox lines={s.logTail || []} height={260} />
          </Stack>
        ) : (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              label="Blocked sites to test (space separated)"
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              fullWidth
              size="small"
            />
            <Button variant="contained" startIcon={<SearchIcon />} onClick={() => setConfirmScan(true)} disabled={!domains.trim()} sx={{ whiteSpace: 'nowrap', px: 3 }}>
              Start scan
            </Button>
          </Stack>
        )}
        {!!s?.status.length && !s.running && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
            Last scan: {s.status[s.status.length - 1]}
          </Typography>
        )}
      </Section>

      {!s?.running && (
        <Section
          title="Scan results"
          subtitle={
            s?.candidates?.length
              ? 'Ranked by how many sites and TLS versions each strategy unblocked. Applying one restarts Zapret-Reloaded and tests your sites.'
              : 'Run a scan to see strategies that work on your connection.'
          }
        >
          {s?.candidates?.length ? (
            <List disablePadding>
              {s.candidates.map((c: Candidate, i: number) => {
                const isCurrent = c.strategy === current
                return (
                  <ListItem key={i} divider disableGutters sx={{ display: 'block', py: 1.5 }}>
                    <Stack direction="row" sx={{ alignItems: 'center', mb: 1, gap: 1, flexWrap: 'wrap' }}>
                      <Typography sx={{ fontWeight: 700, minWidth: 28 }}>#{i + 1}</Typography>
                      {c.coverage.map((cv) => (
                        <Chip key={cv} size="small" label={cv} color={/(\d+)\/\1$/.test(cv) ? 'success' : 'default'} variant="outlined" />
                      ))}
                      <Box sx={{ flex: 1 }} />
                      {isCurrent ? (
                        <Chip size="small" color="primary" label="Active" />
                      ) : (
                        <Button size="small" variant="outlined" disabled={!!applying} onClick={() => apply(c.strategy)}>
                          {applying === c.strategy ? 'Applying…' : 'Apply'}
                        </Button>
                      )}
                    </Stack>
                    <Mono>{c.strategy}</Mono>
                  </ListItem>
                )
              })}
            </List>
          ) : null}
          {applying && <LinearProgress sx={{ mt: 2 }} />}
        </Section>
      )}

      <Section title="Custom strategy" subtitle="Paste desync options yourself (advanced)">
        <Stack spacing={2}>
          <TextField
            multiline
            minRows={2}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5"
            slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
          />
          <Box>
            <Button variant="outlined" disabled={!custom.trim() || !!applying} onClick={() => apply(custom.trim())}>
              Apply and test
            </Button>
          </Box>
        </Stack>
      </Section>

      <Dialog open={confirmScan} onClose={() => setConfirmScan(false)}>
        <DialogTitle>Start a strategy scan?</DialogTitle>
        <DialogContent>
          <Typography>
            The DPI bypass is turned off for the whole network while the scan runs, roughly{' '}
            {Math.max(1, domains.trim().split(/\s+/).length) * 15}–{Math.max(1, domains.trim().split(/\s+/).length) * 20} minutes.
            Zapret-Reloaded is restored automatically when it finishes or is cancelled.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmScan(false)}>Cancel</Button>
          <Button variant="contained" onClick={startScan}>
            Start scan
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!results} onClose={() => setResults(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{allOk ? 'Strategy works' : anyOk ? 'Strategy partly works' : 'Strategy did not work'}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            {results?.res.map((r) => (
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
          <Button variant="contained" onClick={() => setResults(null)}>
            Keep
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
