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
import { HelpTip, Mono, Section, StateChip, Tip, toast } from '../components'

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

function Stat({ label, value, hint, tip }: { label: string; value: React.ReactNode; hint?: string; tip?: string }) {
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
        <Typography variant="overline" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
          {label}
          {tip && <HelpTip title={tip} />}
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
          <Tip title="Starts the DPI bypass engine and adds router firewall rules.">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button variant="contained" color="success" startIcon={<PlayIcon />} disabled={!!busy || s.running} onClick={() => act('start')}>
                Start
              </Button>
            </Box>
          </Tip>
          <Tip title="Stops the bypass and removes its firewall rules (blocked sites won't open until started again).">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button variant="outlined" color="error" startIcon={<StopIcon />} disabled={!!busy || !s.running} onClick={() => act('stop')}>
                Stop
              </Button>
            </Box>
          </Tip>
          <Tip title="Reloads configuration, hostlists, and firewall rules cleanly.">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button variant="outlined" startIcon={<RestartIcon />} disabled={!!busy} onClick={() => act('restart')}>
                Restart
              </Button>
            </Box>
          </Tip>
        </Stack>
        {busy && <LinearProgress sx={{ mt: 2 }} />}
      </Section>

      <Grid container spacing={2}>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat
            label="Uptime"
            value={s.running ? fmtDuration(s.uptimeSec) : '—'}
            hint={s.running ? `pid ${s.pid}` : undefined}
            tip="How long the bypass engine has been running continuously."
          />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat
            label="Memory"
            value={s.running ? fmtBytes(s.rssKB * 1024) : '—'}
            hint="daemon resident"
            tip="RAM currently used by the Zapret-Reloaded engine process."
          />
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
            tip="Initial outgoing packets inspected per connection (only the first few packets are queued; bulk downloads stay fast)."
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
            tip="Initial server reply packets inspected to detect stalls, redirects, or resets for Autohostlist and window sizing."
          />
        </Grid>
      </Grid>

      <Section title="Network">
        <Stack spacing={1}>
          <Row k="WAN interface" v={s.wanIf || '?'} tip="The router's internet uplink where bypass firewall rules attach (e.g. ppp0 for PPPoE)." />
          <Row k="NFQUEUE number" v={s.queue} tip="Linux kernel packet queue ID used to pass selected packets to Zapret-Reloaded." />
          <Row k="TCP ports" v={s.config.PORTS_TCP} tip="Web ports inspected by the engine (usually 80 for HTTP and 443 for HTTPS)." />
          <Row
            k="QUIC (UDP 443)"
            tip="When blocked for LAN devices, browsers fall back from UDP HTTP/3 to TCP 443 so Zapret-Reloaded can unblock sites. Router VPNs are unaffected."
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
            tip="All traffic applies the main strategy to every web connection. Autohostlist only bypasses domains that fail and get learned automatically."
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
          <Row k="Scope" v={s.scope ? `only ${s.scope} (test mode)` : 'whole network'} tip="Whether bypass applies to all devices or only a single test IP set in Settings." />
          <Row
            k="Autostart"
            tip="Automatically starts Zapret-Reloaded when the router boots or reconnects WAN."
            v={<StateChip on={s.autostart} onLabel="Enabled" offLabel="Disabled" />}
          />
          <Row
            k="Watchdog"
            tip="Background health checker that monitors watched sites and can auto-heal if your ISP changes DPI rules."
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
          <Tip title="Show or hide the raw engine flags behind the active strategy.">
            <Button size="small" startIcon={<CodeIcon />} onClick={() => setShowFlags((v) => !v)}>
              {showFlags ? 'Hide flags' : 'Technical flags'}
            </Button>
          </Tip>
        }
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            {activePreset ? activePreset.name : describeStrategy(s.strategy)}
          </Typography>
          {stubbornCount > 0 && (
            <Tip title="Click to manage the Stubborn sites list and strategy in Settings.">
              <Chip
                size="small"
                color="info"
                variant="outlined"
                clickable
                label={`+ ${stubbornCount} stubborn ${stubbornCount === 1 ? 'site' : 'sites'} (multi-profile)`}
                onClick={() => (window.location.hash = 'settings')}
              />
            </Tip>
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

function Row({ k, v, tip }: { k: string; v: React.ReactNode; tip?: string }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 2 }}>
      <Typography color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
        {k}
        {tip && <HelpTip title={tip} />}
      </Typography>
      <Typography component="div" sx={{ fontWeight: 500, textAlign: 'right' }}>
        {v}
      </Typography>
    </Stack>
  )
}
