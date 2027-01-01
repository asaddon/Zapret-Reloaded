import { useEffect, useState } from 'react'
import {
  Alert, Box, Button, Chip, FormControlLabel, Grid, LinearProgress, List, ListItem,
  Stack, Switch, TextField, Typography,
} from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import CheckIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorIcon from '@mui/icons-material/ErrorRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, WatchdogConfig, WatchdogState } from '../api'
import { HelpTip, Section, Tip, toast } from '../components'

function statusMeta(st: string): { label: string; color: 'success' | 'warning' | 'error' | 'info' | 'default'; tip: string } {
  switch (st) {
    case 'healthy':
      return { label: 'Healthy', color: 'success', tip: 'All watched sites passed the last scheduled check.' }
    case 'degraded':
      return { label: 'Degraded', color: 'warning', tip: 'One or more watched sites failed; counting toward auto-heal threshold.' }
    case 'healing':
      return { label: 'Healing…', color: 'info', tip: 'Testing replacement strategies in isolation without interrupting traffic.' }
    case 'cooldown':
      return { label: 'Cooldown', color: 'warning', tip: 'Paused briefly after a recent heal attempt before checking again.' }
    case 'gave_up':
      return { label: 'Gave up', color: 'error', tip: 'Auto-heal tried and could not find a working replacement. Check Strategy manually.' }
    case 'idle':
      return { label: 'Waiting', color: 'info', tip: 'Enabled and waiting for the next scheduled check.' }
    default:
      return { label: 'Disabled', color: 'default', tip: 'Watchdog is turned off. Enable it below to monitor sites automatically.' }
  }
}

export default function Watchdog() {
  const qc = useQueryClient()
  const wd = useQuery({
    queryKey: ['watchdog'],
    queryFn: () => api<WatchdogState>('/watchdog'),
    refetchInterval: (q) => (q.state.data?.status === 'healing' ? 2000 : 10000),
  })
  const [cfg, setCfg] = useState<WatchdogConfig | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (wd.data && !cfg) setCfg(wd.data.config)
  }, [wd.data, cfg])

  const save = async () => {
    if (!cfg) return
    setSaving(true)
    try {
      const next = await api<WatchdogState>('/watchdog', 'PUT', cfg)
      setCfg(next.config)
      qc.setQueryData(['watchdog'], next)
      toast('Watchdog settings saved')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const checkNow = async () => {
    try {
      await api('/watchdog/check', 'POST')
      toast('Watchdog check started', 'info')
      setTimeout(() => qc.invalidateQueries({ queryKey: ['watchdog'] }), 1200)
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  if (wd.isLoading) return <LinearProgress />
  if (wd.error) return <Alert severity="error">{(wd.error as Error).message}</Alert>
  const s = wd.data!
  const domains = s.domains || []
  const events = s.events || []
  const meta = statusMeta(s.status)

  return (
    <Stack spacing={2.5}>
      <Section
        title="Watchdog status"
        subtitle={s.lastReason || 'Monitors watched sites on a schedule and optionally auto-heals with rollback.'}
        action={
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Tip title={meta.tip}>
              <Chip color={meta.color} label={meta.label} />
            </Tip>
            <Tip title="Run a check of all watched sites right now without waiting for the timer.">
              <Button size="small" variant="outlined" startIcon={<RefreshIcon />} onClick={checkNow}>
                Check now
              </Button>
            </Tip>
          </Stack>
        }
      >
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap' }} useFlexGap>
            <Typography variant="body2" color="text.secondary">
              Last check: <strong>{s.lastCheck ? new Date(s.lastCheck).toLocaleString() : 'never'}</strong>
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Next check: <strong>{s.nextCheck ? new Date(s.nextCheck).toLocaleString() : '—'}</strong>
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Failures: <strong>{s.failCount} / {s.config.maxRetries}</strong>
            </Typography>
          </Stack>

          {!!domains.length && (
            <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', gap: 0.75 }} useFlexGap>
              {domains.map((r) => (
                <Tip key={r.domain} title={r.ok ? `HTTP ${r.code} in ${r.ms} ms` : r.error || 'failed'}>
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={r.ok ? <CheckIcon /> : <ErrorIcon />}
                    color={r.ok ? 'success' : 'error'}
                    label={r.ok ? `${r.domain} · ${r.ms}ms` : `${r.domain} · ${r.error || 'failed'}`}
                  />
                </Tip>
              ))}
            </Stack>
          )}
        </Stack>
      </Section>

      {cfg && (
        <Section title="Settings" subtitle="Watchdog is off by default. Auto-heal only switches to a 2× confirmed strategy that passes CDN checks, and reverts automatically if live verification fails.">
          <Stack spacing={2}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <FormControlLabel
                control={<Switch checked={cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} />}
                label={
                  <span>
                    Enable Watchdog
                    <HelpTip title="Periodically tests the watched sites below through Zapret-Reloaded and records results in History." />
                  </span>
                }
              />
              <FormControlLabel
                control={
                  <Switch
                    checked={cfg.autoHeal}
                    onChange={(e) => setCfg({ ...cfg, autoHeal: e.target.checked })}
                    disabled={!cfg.enabled}
                  />
                }
                label={
                  <span>
                    Auto-heal on repeated failures
                    <HelpTip title="If watched sites fail repeatedly, searches for a 2× confirmed replacement that doesn't break normal CDNs — and rolls back if live checks fail." />
                  </span>
                }
              />
            </Stack>

            <TextField
              label={
                <span>
                  Watched sites (space separated)
                  <HelpTip title="Full URLs or bare domains (max 10). Pick sites that are normally blocked by your ISP." />
                </span>
              }
              value={cfg.domains}
              onChange={(e) => setCfg({ ...cfg, domains: e.target.value })}
              size="small"
              fullWidth
            />

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField
                  label={
                    <span>
                      Check interval (min)
                      <HelpTip title="Minutes between scheduled checks while Watchdog is running." />
                    </span>
                  }
                  type="number"
                  size="small"
                  fullWidth
                  value={cfg.intervalMin}
                  onChange={(e) => setCfg({ ...cfg, intervalMin: Number(e.target.value) || 15 })}
                />
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField
                  label={
                    <span>
                      Retries before heal
                      <HelpTip title="Consecutive failed checks required before auto-heal runs (avoids reacting to a brief hiccup)." />
                    </span>
                  }
                  type="number"
                  size="small"
                  fullWidth
                  value={cfg.maxRetries}
                  onChange={(e) => setCfg({ ...cfg, maxRetries: Number(e.target.value) || 3 })}
                />
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField
                  label={
                    <span>
                      Cooldown (min)
                      <HelpTip title="Wait time after an auto-heal attempt before trying another strategy switch." />
                    </span>
                  }
                  type="number"
                  size="small"
                  fullWidth
                  value={cfg.cooldownMin}
                  onChange={(e) => setCfg({ ...cfg, cooldownMin: Number(e.target.value) || 30 })}
                />
              </Grid>
            </Grid>

            <Box>
              <Button variant="contained" onClick={save} disabled={saving}>
                {saving ? 'Saving…' : 'Save Watchdog settings'}
              </Button>
            </Box>
          </Stack>
        </Section>
      )}

      <Section title="History" subtitle="Recent checks and auto-heal actions">
        {!events.length ? (
          <Typography variant="body2" color="text.secondary">
            No events recorded yet.
          </Typography>
        ) : (
          <List disablePadding>
            {events.map((ev, i) => (
              <ListItem key={`${ev.time}-${i}`} divider disableGutters sx={{ py: 1 }}>
                <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', width: '100%', flexWrap: 'wrap' }} useFlexGap>
                  <Chip
                    size="small"
                    variant="outlined"
                    color={
                      ev.kind === 'heal' || ev.kind === 'recovered'
                        ? 'success'
                        : ev.kind === 'degraded' || ev.kind === 'reverted'
                          ? 'warning'
                          : ev.kind === 'error'
                            ? 'error'
                            : 'default'
                    }
                    label={ev.kind}
                  />
                  <Typography variant="body2" sx={{ flex: 1 }}>
                    {ev.message}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {new Date(ev.time).toLocaleString()}
                  </Typography>
                </Stack>
              </ListItem>
            ))}
          </List>
        )}
      </Section>
    </Stack>
  )
}
