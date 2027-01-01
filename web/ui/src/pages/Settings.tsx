import { useEffect, useState } from 'react'
import { Alert, Box, Button, Collapse, FormControlLabel, Grid, LinearProgress, Stack, Switch, TextField, Typography } from '@mui/material'
import CodeIcon from '@mui/icons-material/CodeRounded'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import DeleteIcon from '@mui/icons-material/DeleteOutlineRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, describeStrategy, explainStrategy } from '../api'
import { HelpTip, Section, Tip, toast } from '../components'

const fields = [
  { key: 'PORTS_TCP', label: 'TCP ports', help: 'Comma separated, e.g. 80,443', tip: 'Only traffic to these destination TCP ports is queued to Zapret-Reloaded. Keep 80,443 for normal web browsing.' },
  { key: 'PKT_OUT', label: 'Outgoing packets per connection', help: 'How many first packets are processed', tip: 'Number of initial client packets inspected per connection (auto-bumped to 16 when Autohostlist is on so failures can be detected).' },
  { key: 'PKT_IN', label: 'Incoming packets per connection', help: 'Replies processed', tip: 'Number of initial server reply packets inspected for window-shrink fixes and failure detection.' },
  { key: 'WAN_IF', label: 'WAN interface', help: 'Empty = detect automatically (ppp0 for PPPoE)', tip: 'Leave blank to auto-detect your active internet interface. Override only if you have a custom multi-WAN setup.' },
  { key: 'SCOPE_IP', label: 'Test mode: only this IP', help: 'Empty = whole network. Set a LAN client IP to try changes safely', tip: 'Enter a single device IP (e.g. 10.1.1.50) to limit DPI bypass to just that device while testing.' },
]

export default function Settings() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Record<string, string>>('/settings') })
  const hosts = useQuery({ queryKey: ['hostlist'], queryFn: () => api<{ path: string; content: string }>('/hostlist') })
  const stubborn = useQuery({
    queryKey: ['stubborn'],
    queryFn: () => api<{ path: string; content: string; strategy: string; defaultStrategy: string }>('/stubborn'),
  })
  const autoList = useQuery({
    queryKey: ['autohostlist'],
    queryFn: () => api<{ path: string; enabled: boolean; content: string; count: number }>('/autohostlist'),
  })
  const [vals, setVals] = useState<Record<string, string>>({})
  const [hostText, setHostText] = useState('')
  const [stubText, setStubText] = useState('')
  const [stubStrat, setStubStrat] = useState('')
  const [autoText, setAutoText] = useState('')
  const [showStubFlags, setShowStubFlags] = useState(false)
  const [restart, setRestart] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (settings.data) setVals(settings.data)
  }, [settings.data])
  useEffect(() => {
    if (hosts.data) setHostText(hosts.data.content)
  }, [hosts.data])
  useEffect(() => {
    if (stubborn.data) {
      setStubText(stubborn.data.content)
      setStubStrat(stubborn.data.strategy)
    }
  }, [stubborn.data])
  useEffect(() => {
    if (autoList.data) setAutoText(autoList.data.content)
  }, [autoList.data])

  const quicChanged = settings.data ? (vals.BLOCK_QUIC === '1' ? '1' : '0') !== (settings.data.BLOCK_QUIC === '1' ? '1' : '0') : false
  const autoChanged = settings.data ? (vals.AUTO_HOSTLIST === '1' ? '1' : '0') !== (settings.data.AUTO_HOSTLIST === '1' ? '1' : '0') : false
  const changed = settings.data ? fields.filter((f) => (vals[f.key] ?? '') !== (settings.data[f.key] ?? '')) : []
  const changeCount = changed.length + (quicChanged ? 1 : 0) + (autoChanged ? 1 : 0)

  const save = async () => {
    setBusy(true)
    try {
      const values: Record<string, string> = {}
      changed.forEach((f) => (values[f.key] = vals[f.key] ?? ''))
      if (quicChanged) values.BLOCK_QUIC = vals.BLOCK_QUIC === '1' ? '1' : '0'
      if (autoChanged) values.AUTO_HOSTLIST = vals.AUTO_HOSTLIST === '1' ? '1' : '0'
      await api('/settings', 'PUT', { values, restart })
      toast(restart ? 'Saved and restarted' : 'Saved')
      qc.invalidateQueries()
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveHosts = async () => {
    setBusy(true)
    try {
      const r = await api<{ lines: number }>('/hostlist', 'PUT', { content: hostText, restart })
      toast(`Exclude list saved (${r.lines} entries)`)
      qc.invalidateQueries({ queryKey: ['hostlist'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const stubDirty =
    stubText !== (stubborn.data?.content ?? '') ||
    stubStrat.trim() !== (stubborn.data?.strategy ?? '').trim()
  const stubEntries = stubText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')).length

  const saveStubborn = async () => {
    setBusy(true)
    try {
      const r = await api<{ lines: number }>('/stubborn', 'PUT', {
        content: stubText,
        strategy: stubStrat.trim(),
        restart,
      })
      toast(r.lines > 0 ? `Stubborn list saved (${r.lines} entries, multi-profile active)` : 'Stubborn list cleared (single-profile mode)')
      qc.invalidateQueries({ queryKey: ['stubborn'] })
      qc.invalidateQueries({ queryKey: ['status'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const autoEntries = autoText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')).length

  const saveAutoList = async (content: string) => {
    setBusy(true)
    try {
      const r = await api<{ lines: number }>('/autohostlist', 'PUT', { content, restart: false })
      setAutoText(content)
      toast(r.lines > 0 ? `Learned list saved (${r.lines} entries, live-reloaded)` : 'Learned list cleared')
      qc.invalidateQueries({ queryKey: ['autohostlist'] })
      qc.invalidateQueries({ queryKey: ['status'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  if (settings.isLoading) return <LinearProgress />
  if (settings.error) return <Alert severity="error">{(settings.error as Error).message}</Alert>

  return (
    <Stack spacing={3}>
      <FormControlLabel
        control={<Switch checked={restart} onChange={(e) => setRestart(e.target.checked)} />}
        label={
          <span>
            Restart Zapret-Reloaded after saving
            <HelpTip title="Applies firewall and list changes immediately. Turn off if you want to edit several sections before restarting once." />
          </span>
        }
      />
      <Section title="Firewall" subtitle="Which traffic is sent to Zapret-Reloaded">
        <Grid container spacing={2}>
          {fields.map((f) => (
            <Grid key={f.key} size={{ xs: 12, sm: 6 }}>
              <TextField
                label={
                  <span>
                    {f.label}
                    <HelpTip title={f.tip} />
                  </span>
                }
                helperText={f.help}
                value={vals[f.key] ?? ''}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
                fullWidth
                size="small"
              />
            </Grid>
          ))}
        </Grid>
        <Box sx={{ mt: 2 }}>
          <FormControlLabel
            control={
              <Switch
                checked={vals.BLOCK_QUIC === '1'}
                onChange={(e) => setVals({ ...vals, BLOCK_QUIC: e.target.checked ? '1' : '0' })}
              />
            }
            label={
              <span>
                Block QUIC (UDP 443)
                <HelpTip title="Forces browsers from HTTP/3 (UDP 443) back to TCP 443 so Zapret-Reloaded can process them. Scoped to LAN-to-WAN only, so router VPNs/WireGuard are safe." />
              </span>
            }
          />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', ml: 5.5, mt: -0.5 }}>
            Rejects LAN-to-WAN UDP 443 so browsers fall back to TCP 443 through Zapret-Reloaded (router VPNs/WireGuard are unaffected; avoid if a LAN device runs a VPN on UDP 443).
          </Typography>
        </Box>
        <Box sx={{ mt: 1.5 }}>
          <FormControlLabel
            control={
              <Switch
                checked={vals.AUTO_HOSTLIST === '1'}
                onChange={(e) => setVals({ ...vals, AUTO_HOSTLIST: e.target.checked ? '1' : '0' })}
              />
            }
            label={
              <span>
                Autohostlist mode (only bypass blocked sites)
                <HelpTip title="Leaves unblocked sites completely untouched and learns blocked domains automatically after 2 quick resets/stalls." />
              </span>
            }
          />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', ml: 5.5, mt: -0.5 }}>
            Off (recommended): bypasses all web traffic with zero first-load delay. On: leaves normal sites untouched and auto-learns blocked domains after 2 quick failures (queues 16 packets; pair with Block QUIC for best results).
          </Typography>
        </Box>
        <Box sx={{ mt: 2 }}>
          <Button variant="contained" disabled={!changeCount || busy} onClick={save}>
            Save{changeCount ? ` (${changeCount})` : ''}
          </Button>
        </Box>
      </Section>

      <Section
        title="Stubborn sites (Multi-profile)"
        subtitle={
          <>
            Domains routed through a heavier window-shrink strategy so your fast main strategy stays untouched for everything else · <code>{stubborn.data?.path}</code>
          </>
        }
        action={
          <Tip title="Show or edit the raw strategy flags used only for Stubborn sites.">
            <Button size="small" startIcon={<CodeIcon />} onClick={() => setShowStubFlags((v) => !v)}>
              {showStubFlags ? 'Hide flags' : 'Strategy flags'}
            </Button>
          </Tip>
        }
      >
        <TextField
          multiline
          minRows={4}
          maxRows={14}
          value={stubText}
          onChange={(e) => setStubText(e.target.value)}
          fullWidth
          placeholder={'paradisehill.cc'}
          slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
        />
        <Collapse in={showStubFlags}>
          <Stack spacing={1} sx={{ mt: 2 }}>
            {stubStrat.trim() && (
              <Typography variant="body2" color="text.secondary">
                <strong>{describeStrategy(stubStrat)}</strong> — {explainStrategy(stubStrat)}
              </Typography>
            )}
            <TextField
              label="Stubborn-site strategy flags"
              multiline
              minRows={2}
              value={stubStrat}
              onChange={(e) => setStubStrat(e.target.value)}
              fullWidth
              slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
            />
            <Box>
              <Button
                size="small"
                disabled={!stubborn.data?.defaultStrategy || stubStrat === stubborn.data?.defaultStrategy}
                onClick={() => setStubStrat(stubborn.data?.defaultStrategy ?? '')}
              >
                Reset to default
              </Button>
            </Box>
          </Stack>
        </Collapse>
        <Stack direction="row" spacing={2} sx={{ mt: 2, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Tip title="Saves the Stubborn sites list and strategy flags (URLs are cleaned to domains automatically).">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button variant="contained" disabled={busy || !stubDirty} onClick={saveStubborn}>
                Save stubborn list
              </Button>
            </Box>
          </Tip>
          <Typography variant="body2" color="text.secondary">
            {stubEntries > 0
              ? `${stubEntries} ${stubEntries === 1 ? 'entry' : 'entries'} · multi-profile active`
              : '0 entries · multi-profile off'}
          </Typography>
        </Stack>
      </Section>

      {(vals.AUTO_HOSTLIST === '1' || (autoList.data?.count ?? 0) > 0) && (
        <Section
          title="Learned blocked sites (Autohostlist)"
          subtitle={
            <>
              Auto-populated by Zapret-Reloaded when a domain fails. Changes reload live without restarting · <code>{autoList.data?.path}</code>
            </>
          }
          action={
            <Stack direction="row" spacing={1}>
              <Tip title="Removes all auto-learned domains immediately (live-reloaded without restarting).">
                <Box component="span" sx={{ display: 'inline-flex' }}>
                  <Button size="small" color="inherit" startIcon={<DeleteIcon />} disabled={busy || !autoEntries} onClick={() => saveAutoList('')}>
                    Clear all
                  </Button>
                </Box>
              </Tip>
              <Tip title="Reloads the learned list from disk to see newly captured domains.">
                <Button size="small" startIcon={<RefreshIcon />} onClick={() => autoList.refetch()}>
                  Refresh
                </Button>
              </Tip>
            </Stack>
          }
        >
          <TextField
            multiline
            minRows={4}
            maxRows={14}
            value={autoText}
            onChange={(e) => setAutoText(e.target.value)}
            fullWidth
            placeholder="(no domains learned yet)"
            slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
          />
          <Stack direction="row" spacing={2} sx={{ mt: 2, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
            <Tip title="Saves edits directly to hosts-auto.txt — takes effect immediately without restarting.">
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Button variant="contained" disabled={busy || autoText === (autoList.data?.content ?? '')} onClick={() => saveAutoList(autoText)}>
                  Save learned list
                </Button>
              </Box>
            </Tip>
            <Typography variant="body2" color="text.secondary">
              {autoEntries} {autoEntries === 1 ? 'domain' : 'domains'} learned
            </Typography>
          </Stack>
        </Section>
      )}

      <Section title="Excluded sites" subtitle={<>Hostnames that are never touched, one per line · <code>{hosts.data?.path}</code></>}>
        <TextField
          multiline
          minRows={8}
          maxRows={20}
          value={hostText}
          onChange={(e) => setHostText(e.target.value)}
          fullWidth
          placeholder={'bank.example.com\ngov.example'}
          slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
        />
        <Stack direction="row" spacing={2} sx={{ mt: 2, alignItems: 'center' }}>
          <Tip title="Saves domains that Zapret-Reloaded will always leave completely untouched.">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button variant="contained" disabled={busy || hostText === (hosts.data?.content ?? '')} onClick={saveHosts}>
                Save list
              </Button>
            </Box>
          </Tip>
          <Typography variant="body2" color="text.secondary">
            {hostText.split('\n').filter((l) => l.trim()).length} entries
          </Typography>
        </Stack>
      </Section>
      {busy && <LinearProgress />}
    </Stack>
  )
}
