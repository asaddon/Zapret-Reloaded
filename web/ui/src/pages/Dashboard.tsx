import { useState } from 'react'
import {
  Alert, Box, Button, Card, CardContent, Grid, LinearProgress, Stack, Switch, Tooltip, Typography,
} from '@mui/material'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import StopIcon from '@mui/icons-material/StopRounded'
import RestartIcon from '@mui/icons-material/RestartAltRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, fmtBytes, fmtDuration, Status } from '../api'
import { Mono, Section, StateChip, toast } from '../components'

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardContent>
        <Typography variant="overline" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="h5" sx={{ fontWeight: 600, wordBreak: 'break-word' }}>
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
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status'), refetchInterval: 5000 })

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

  const toggleIpfix = async (on: boolean) => {
    try {
      await api('/ipfix', 'POST', { on })
      toast(on ? 'Site scanner enabled' : 'Site scanner disabled')
    } catch (e: any) {
      toast(e.message, 'error')
    }
    qc.invalidateQueries({ queryKey: ['status'] })
  }

  if (st.isLoading) return <LinearProgress />
  if (st.error) return <Alert severity="error">{(st.error as Error).message}</Alert>
  const s = st.data!
  const out = s.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_OUT')
  const inn = s.rules?.find((r) => r.chain === 'ZAPRET_RELOADED_IN')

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
            hint={out ? `${fmtBytes(out.bytes)} processed` : 'no rules'}
          />
        </Grid>
        <Grid size={{ xs: 6, md: 3 }}>
          <Stat
            label="Incoming queued"
            value={inn ? inn.packets.toLocaleString() : '—'}
            hint={inn ? `${fmtBytes(inn.bytes)} processed` : 'no rules'}
          />
        </Grid>
      </Grid>

      <Grid container spacing={2}>
        <Grid size={{ xs: 12, md: 6 }}>
          <Section title="Network">
            <Stack spacing={1}>
              <Row k="WAN interface" v={s.wanIf || '?'} />
              <Row k="NFQUEUE number" v={s.queue} />
              <Row k="TCP ports" v={s.config.PORTS_TCP} />
              <Row k="Scope" v={s.scope ? `only ${s.scope} (test mode)` : 'whole network'} />
              <Row
                k="Autostart"
                v={<StateChip on={s.autostart} onLabel="Enabled" offLabel="Disabled" />}
              />
            </Stack>
          </Section>
        </Grid>
        <Grid size={{ xs: 12, md: 6 }}>
          <Section title="Site scanner" subtitle="Background check every 10 min for sites blocked by IP (report only)">
            <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <Typography>{s.ipfixOn ? 'Enabled' : 'Disabled'}</Typography>
              <Switch checked={s.ipfixOn} onChange={(e) => toggleIpfix(e.target.checked)} />
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Results are under Tools → Logs → Site scanner.
            </Typography>
          </Section>
        </Grid>
      </Grid>

      <Section title="Active strategy" subtitle="Change it on the Strategy tab">
        <Tooltip title="DPI desync options">
          <Box>
            <Mono>{s.strategy}</Mono>
          </Box>
        </Tooltip>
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
