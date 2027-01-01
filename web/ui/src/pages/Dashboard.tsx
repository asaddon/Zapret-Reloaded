import { useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Card, CardContent, Chip, Collapse, Grid, LinearProgress, Stack, Typography,
} from '@mui/material'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import StopIcon from '@mui/icons-material/StopRounded'
import RestartIcon from '@mui/icons-material/RestartAltRounded'
import CodeIcon from '@mui/icons-material/CodeRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, describeStrategy, explainStrategy, fmtBytes, fmtDuration, Preset, Status, WatchdogState } from '../api'
import { Mono, Section, StateChip, toast } from '../components'

function watchdogChipMeta(st?: string): { label: string; color: 'success' | 'warning' | 'error' | 'info' | 'default' } {
  switch (st) {
    case 'healthy':
      return { label: 'Healthy', color: 'success' }
    case 'degraded':
      return { label: 'Degraded', color: 'warning' }
    case 'healing':
      return { label: 'Healing…', color: 'info' }
    case 'cooldown':
      return { label: 'Cooldown', color: 'warning' }
    case 'gave_up':
      return { label: 'Gave up', color: 'error' }
    case 'idle':
      return { label: 'Waiting', color: 'info' }
    default:
      return { label: 'Disabled', color: 'default' }
  }
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card
      variant="outlined"
      sx={{
        height: '100%',
        transition: 'border-color 160ms ease',
        '&:hover': { borderColor: 'secondary.main' },
      }}
    >
      <CardContent>
        <Typography variant="overline" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="h5" sx={{ fontWeight: 700, wordBreak: 'break-word', fontVariantNumeric: 'tabular-nums' }}>
          {value}
        </Typography>
        {hint && (
          <Typography variant="caption" color="text.secondary">
            {hint}
          </Typography>
        )}
      </CardContent>
    </Card>
  )
}

export default function Dashboard() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState('')
  const [showFlags, setShowFlags] = useState(false)
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status'), refetchInterval: 5000 })
  const presets = useQuery({ queryKey: ['presets'], queryFn: () => api<Preset[]>('/presets'), staleTime: Infinity })
  const wd = useQuery({ queryKey: ['watchdog'], queryFn: () => api<WatchdogState>('/watchdog'), refetchInterval: 10000 })

  const prevSample = useRef<{ ts: number; out?: number; inn?: number } | null>(null)
  const [rates, setRates] = useState<{ outRate: number | null; inRate: number | null }>({ outRate: null, inRate: null })

  const outPkts = st.data?.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_OUT')?.packets
  const inPkts = st.data?.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_IN')?.packets

  useEffect(() => {
    if (outPkts === undefined && inPkts === undefined) return
    const now = Date.now()
    const prev = prevSample.current
    if (prev) {
      const dt = (now - prev.ts) / 1000
      if (dt >= 1) {
        const nextOut = prev.out !== undefined && outPkts !== undefined && outPkts >= prev.out ? Math.round((outPkts - prev.out) / dt) : null
        const nextIn = prev.inn !== undefined && inPkts !== undefined && inPkts >= prev.inn ? Math.round((inPkts - prev.inn) / dt) : null
        setRates({ outRate: nextOut, inRate: nextIn })
        prevSample.current = { ts: now, out: outPkts, inn: inPkts }
      }
    } else {
      prevSample.current = { ts: now, out: outPkts, inn: inPkts }
    }
  }, [outPkts, inPkts])

  const act = async (action: string) => {
    setBusy(action)
    try {
      const r = await api<{ ok: boolean; output: string }>(`/service/${action}`, 'POST')
      toast(r.ok ? `Zapret-Reloaded ${action}ed` : `${action} failed: ${r.output}`, r.ok ? 'success' : 'error')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy('')
      qc.invalidateQueries({ queryKey: ['status'] })
    }
  }

  if (st.isLoading) return <LinearProgress />
  if (st.error) return <Alert severity="error">{(st.error as Error).message}</Alert>
  const s = st.data!
  const out = s.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_OUT')
  const inn = s.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_IN')

  const activePreset = presets.data?.find((p) => p.strategy === s.strategy)
  const stubbornCount = s.stubbornCount ?? 0
  const stubbornStrat = s.stubbornStrategy || ''
  const stubbornPreset = stubbornStrat ? presets.data?.find((p) => p.strategy === stubbornStrat) : undefined

  return (
    <Stack spacing={3}>
      {s.scanRunning && (
        <Alert severity="warning">
          A strategy scan is running, so the bypass is paused until it finishes. See the Strategy tab.
        </Alert>
      )}
      {!s.running && !s.scanRunning && (
        <Alert severity="error">
          Zapret-Reloaded is stopped: blocked sites will not load.{' '}
          {!s.autostart && 'Autostart is off because it was stopped on purpose.'}
        </Alert>
      )}

      <Section
        title="Service"
        subtitle={`${s.router.model || 'Router'} · firmware ${s.router.firmware || '?'} · ${s.version || '?'}`}
        action={<StateChip on={s.running} />}
      >
        <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', gap: 1.5 }} useFlexGap>
          <Button variant="contained" color="success" startIcon={<PlayIcon />} disabled={!!busy || s.running} onClick={() => act('start')}>
            Start
          </Button>
          <Button variant="outlined" color="error" startIcon={<StopIcon />} disabled={!!busy || !s.running} onClick={() => act('stop')}>
            Stop
          </Button>
          <Button variant="outlined" startIcon={<RestartIcon />} disabled={!!busy} onClick={() => act('restart')}>
            Restart
          </Button>
        </Stack>
        {busy && <LinearProgress sx={{ mt: 2 }} />}
      </Section>

      <Grid container spacing={2}>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat label="Uptime" value={s.running ? fmtDuration(s.uptimeSec) : '—'} hint={s.running ? `pid ${s.pid}` : undefined} />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat label="Memory" value={s.running ? fmtBytes(s.rssKB * 1024) : '—'} hint="daemon resident" />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat
            label="Outgoing queued"
            value={out ? out.packets.toLocaleString() : '—'}
            hint={
              out
                ? rates.outRate !== null
                  ? `${rates.outRate.toLocaleString()} pkts/s · ${fmtBytes(out.bytes)}`
                  : `${fmtBytes(out.bytes)} processed`
                : 'no rules'
            }
          />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat
            label="Incoming queued"
            value={inn ? inn.packets.toLocaleString() : '—'}
            hint={
              inn
                ? rates.inRate !== null
                  ? `${rates.inRate.toLocaleString()} pkts/s · ${fmtBytes(inn.bytes)}`
                  : `${fmtBytes(inn.bytes)} processed`
                : 'no rules'
            }
          />
        </Grid>
      </Grid>

      <Section title="Network">
        <Stack spacing={1}>
          <Row k="WAN interface" v={s.wanIf || '?'} />
          <Row k="NFQUEUE number" v={s.queue} />
          <Row k="TCP ports" v={s.config.PORTS_TCP} />
          <Row
            k="QUIC (UDP 443)"
            v={
              s.blockQuic ? (
                <Chip size="small" color="info" variant="outlined" label="Blocked (TCP fallback)" />
              ) : (
                'Allowed'
              )
            }
          />
          <Row
            k="Mode"
            v={
              s.autoHostlist ? (
                <Chip
                  size="small"
                  clickable
                  color="info"
                  variant="outlined"
                  label={`Autohostlist (${s.autoHostlistCount ?? 0} learned)`}
                  onClick={() => (window.location.hash = 'settings')}
                />
              ) : (
                'All traffic'
              )
            }
          />
          <Row k="Scope" v={s.scope ? `only ${s.scope} (test mode)` : 'whole network'} />
          <Row
            k="Autostart"
            v={<StateChip on={s.autostart} onLabel="Enabled" offLabel="Disabled" />}
          />
          <Row
            k="Watchdog"
            v={
              <Chip
                size="small"
                clickable
                variant="outlined"
                color={watchdogChipMeta(wd.data?.status).color}
                label={watchdogChipMeta(wd.data?.status).label}
                onClick={() => (window.location.hash = 'watchdog')}
              />
            }
          />
        </Stack>
      </Section>

      <Section
        title="Active strategy"
        subtitle={activePreset ? activePreset.description : explainStrategy(s.strategy)}
        action={
          <Button size="small" startIcon={<CodeIcon />} onClick={() => setShowFlags((v) => !v)}>
            {showFlags ? 'Hide flags' : 'Technical flags'}
          </Button>
        }
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            {activePreset ? activePreset.name : describeStrategy(s.strategy)}
          </Typography>
          {stubbornCount > 0 && (
            <Chip
              size="small"
              color="info"
              variant="outlined"
              clickable
              label={`+ ${stubbornCount} stubborn ${stubbornCount === 1 ? 'site' : 'sites'} (multi-profile)`}
              onClick={() => (window.location.hash = 'settings')}
            />
          )}
        </Stack>
        {stubbornCount > 0 && stubbornStrat && (
          <Box sx={{ mt: 1.25, pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
              <Typography variant="body2" color="text.secondary">
                Stubborn ({stubbornCount} {stubbornCount === 1 ? 'site' : 'sites'}):
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {stubbornPreset ? stubbornPreset.name : describeStrategy(stubbornStrat)}
              </Typography>
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
              {stubbornPreset ? stubbornPreset.description : explainStrategy(stubbornStrat)}
            </Typography>
          </Box>
        )}
        <Collapse in={showFlags}>
          <Stack spacing={1.25} sx={{ mt: 1.5 }}>
            {stubbornCount > 0 && stubbornStrat ? (
              <>
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    Main
                  </Typography>
                  <Mono>{s.strategy}</Mono>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    Stubborn ({stubbornCount} {stubbornCount === 1 ? 'site' : 'sites'})
                  </Typography>
                  <Mono>{stubbornStrat}</Mono>
                </Box>
              </>
            ) : (
              <Mono>{s.strategy}</Mono>
            )}
          </Stack>
        </Collapse>
      </Section>
    </Stack>
  )
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 2 }}>
      <Typography color="text.secondary">{k}</Typography>
      <Typography component="div" sx={{ fontWeight: 500, textAlign: 'right' }}>
        {v}
      </Typography>
    </Stack>
  )
}
