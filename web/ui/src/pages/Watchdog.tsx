import { useEffect, useMemo, useState } from 'react'
import {
  Alert, Box, Button, Card, CardContent, Chip, FormControlLabel, Grid, LinearProgress, List, ListItem,
  Stack, Switch, TextField, Typography,
} from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import DeleteIcon from '@mui/icons-material/DeleteOutlineRounded'
import CheckIcon from '@mui/icons-material/CheckCircleRounded'
import ErrorIcon from '@mui/icons-material/ErrorRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, WatchdogConfig, WatchdogProfileState, WatchdogState } from '../api'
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
      return { label: 'Disabled', color: 'default', tip: 'Turned off. Enable it below to monitor sites automatically.' }
  }
}

function ProfileCard({
  title,
  subtitle,
  profile,
  maxRetries,
}: {
  title: string
  subtitle: string
  profile: WatchdogProfileState
  maxRetries: number
}) {
  const meta = statusMeta(profile.status)
  const domains = profile.domains || []
  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardContent>
        <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 0.75, gap: 1 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            {title}
          </Typography>
          <Tip title={meta.tip}>
            <Chip size="small" color={meta.color} label={meta.label} />
          </Tip>
        </Stack>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          {subtitle}
        </Typography>
        {profile.status === 'disabled' ? (
          <Typography variant="body2" color="text.secondary">
            Disabled.
          </Typography>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {profile.lastReason || 'No check run yet.'} · Failures: <strong>{profile.failCount} / {maxRetries}</strong>
            </Typography>
            {!!domains.length && (
              <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap', gap: 0.75 }} useFlexGap>
                {domains.map((r) => (
                  <Tip key={r.domain} title={r.ok ? `HTTP ${r.code} in ${r.ms} ms${r.tlsVersion ? ` · TLS ${r.tlsVersion}` : ''}` : r.error || 'failed'}>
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
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default function Watchdog() {
  const qc = useQueryClient()
  const wd = useQuery({
    queryKey: ['watchdog'],
    queryFn: () => api<WatchdogState>('/watchdog'),
    refetchInterval: (q) => (q.state.data?.status === 'healing' ? 2000 : 10000),
  })
  const stubborn = useQuery({
    queryKey: ['stubborn'],
    queryFn: () => api<{ content: string }>('/stubborn'),
  })
  const [cfg, setCfg] = useState<WatchdogConfig | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (wd.data && !cfg) {
      setCfg({
        ...wd.data.config,
        stubbornEnabled: !!wd.data.config.stubbornEnabled,
        stubbornDomains: wd.data.config.stubbornDomains || '',
      })
    }
  }, [wd.data, cfg])

  const stubbornEntries = useMemo(
    () =>
      (stubborn.data?.content || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#')),
    [stubborn.data?.content],
  )

  const mainStubbornOverlap = useMemo(() => {
    if (!cfg || !stubbornEntries.length) return []
    const stubSet = new Set(stubbornEntries.map((d) => d.toLowerCase()))
    return cfg.domains
      .split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase())
      .filter((d) => d && stubSet.has(d))
  }, [cfg, stubbornEntries])

  const removeStubbornFromMain = () => {
    if (!cfg) return
    const stubSet = new Set(stubbornEntries.map((d) => d.toLowerCase()))
    const kept = cfg.domains
      .split(/[\s,;]+/)
      .map((d) => d.trim())
      .filter((d) => d && !stubSet.has(d.toLowerCase()))
    setCfg({ ...cfg, domains: kept.length ? kept.join(' ') : 'pornhub.com xvideos.com' })
  }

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

  const clearHistory = async () => {
    try {
      await api('/watchdog/history', 'DELETE')
      qc.invalidateQueries({ queryKey: ['watchdog'] })
      toast('Watchdog history cleared')
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  if (wd.isLoading) return <LinearProgress />
  if (wd.error) return <Alert severity="error">{(wd.error as Error).message}</Alert>
  const s = wd.data!
  const events = s.events || []
  const meta = statusMeta(s.status)
  const mainProfile: WatchdogProfileState = s.main || {
    status: s.status,
    failCount: s.failCount,
    healFails: s.healFails,
    cooldownUntil: s.cooldownUntil,
    lastReason: s.lastReason,
    domains: s.domains || [],
  }
  const stubProfile: WatchdogProfileState = s.stubborn || {
    status: s.config.stubbornEnabled ? 'idle' : 'disabled',
    failCount: 0,
    healFails: 0,
    domains: [],
  }
  const showStubbornCard = !!s.config.stubbornEnabled || stubbornEntries.length > 0

  return (
    <Stack spacing={2.5}>
      <Section
        title="Watchdog status"
        subtitle="Monitors Main and Stubborn profiles independently, rotating only Standard presets for Main and Stubborn-first presets for Stubborn."
        action={
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Tip title={meta.tip}>
              <Chip color={meta.color} label={meta.label} />
            </Tip>
            <Tip title={s.config.enabled ? 'Run a check of enabled profiles right now without waiting for the timer.' : 'Enable and save Watchdog first to run checks.'}>
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Button size="small" variant="outlined" startIcon={<RefreshIcon />} disabled={!s.config.enabled} onClick={checkNow}>
                  Check now
                </Button>
              </Box>
            </Tip>
          </Stack>
        }
      >
        <Stack spacing={2}>
          {(s.config.enabled || s.lastCheck) && (
            <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap' }} useFlexGap>
              <Typography variant="body2" color="text.secondary">
                Last check: <strong>{s.lastCheck ? new Date(s.lastCheck).toLocaleString() : 'never'}</strong>
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Next check: <strong>{s.nextCheck ? new Date(s.nextCheck).toLocaleString() : '—'}</strong>
              </Typography>
            </Stack>
          )}

          <Grid container spacing={2}>
            <Grid size={{ xs: 12, md: showStubbornCard ? 6 : 12 }}>
              <ProfileCard
                title="Main profile"
                subtitle="Rotates Standard presets only so browsing stays fast."
                profile={mainProfile}
                maxRetries={s.config.maxRetries}
              />
            </Grid>
            {showStubbornCard && (
              <Grid size={{ xs: 12, md: 6 }}>
                <ProfileCard
                  title="Stubborn profile"
                  subtitle="Rotates Stubborn-first presets independently (TLS 1.2 fallback allowed)."
                  profile={stubProfile}
                  maxRetries={s.config.maxRetries}
                />
              </Grid>
            )}
          </Grid>
        </Stack>
      </Section>

      {cfg && (
        <Section
          title="Settings"
          subtitle="Watchdog is off by default. Auto-heal only switches to a 2× confirmed replacement that passes CDN checks, and reverts automatically if live verification fails."
        >
          <Stack spacing={2}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ flexWrap: 'wrap' }} useFlexGap>
              <FormControlLabel
                control={<Switch checked={cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} />}
                label={
                  <span>
                    Enable Watchdog
                    <HelpTip title="Periodically tests watched sites through Zapret-Reloaded and records results in History." />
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
                    <HelpTip title="Rotates only the failing profile to a 2× confirmed preset that passes CDN checks, with automatic rollback." />
                  </span>
                }
              />
              <FormControlLabel
                control={
                  <Switch
                    checked={cfg.stubbornEnabled}
                    onChange={(e) => setCfg({ ...cfg, stubbornEnabled: e.target.checked })}
                    disabled={!cfg.enabled}
                  />
                }
                label={
                  <span>
                    Also monitor Stubborn sites
                    <HelpTip title="Checks your Stubborn sites separately and rotates only STUBBORN_STRATEGY without touching your fast Main strategy." />
                  </span>
                }
              />
            </Stack>

            <TextField
              label={
                <span>
                  Main watched sites (space separated)
                  <HelpTip title="Full URLs or bare domains (max 10). Use normal blocked sites handled by your Main strategy." />
                </span>
              }
              value={cfg.domains}
              onChange={(e) => setCfg({ ...cfg, domains: e.target.value })}
              size="small"
              fullWidth
            />

            {mainStubbornOverlap.length > 0 && (
              <Alert
                severity="info"
                sx={{ py: 0.5 }}
                action={
                  <Button color="inherit" size="small" onClick={removeStubbornFromMain}>
                    Remove from Main
                  </Button>
                }
              >
                <strong>{mainStubbornOverlap.join(', ')}</strong> {mainStubbornOverlap.length === 1 ? 'is' : 'are'} in your Stubborn sites list — keep Main watched sites separate so Main auto-heal only checks normal sites.
              </Alert>
            )}

            {cfg.stubbornEnabled && (
              <TextField
                label={
                  <span>
                    Stubborn watched sites (optional — blank = auto-watch Stubborn list)
                    <HelpTip title="Leave blank to automatically watch up to 10 sites from your Stubborn sites list, or specify a custom subset." />
                  </span>
                }
                value={cfg.stubbornDomains}
                onChange={(e) => setCfg({ ...cfg, stubbornDomains: e.target.value })}
                placeholder={
                  stubbornEntries.length
                    ? `Auto: ${stubbornEntries.slice(0, 10).join(' ')}`
                    : 'Leave blank to watch your Stubborn sites list automatically'
                }
                size="small"
                fullWidth
              />
            )}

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

      {(s.config.enabled || events.length > 0) && (
        <Section
          title="History"
          subtitle="Recent checks and auto-heal actions (kept in memory only)"
          action={
            <Tip title="Clears recent Watchdog events from memory.">
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Button size="small" color="inherit" startIcon={<DeleteIcon />} disabled={!events.length} onClick={clearHistory}>
                  Clear
                </Button>
              </Box>
            </Tip>
          }
        >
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
      )}
    </Stack>
  )
}
