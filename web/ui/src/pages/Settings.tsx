import { useEffect, useState } from 'react'
import { Alert, Box, Button, FormControlLabel, Grid, LinearProgress, Stack, Switch, TextField, Typography } from '@mui/material'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { Section, toast } from '../components'

const fields = [
  { key: 'PORTS_TCP', label: 'TCP ports', help: 'Comma separated, e.g. 80,443' },
  { key: 'PKT_OUT', label: 'Outgoing packets per connection', help: 'How many first packets are processed' },
  { key: 'PKT_IN', label: 'Incoming packets per connection', help: 'Replies processed' },
  { key: 'WAN_IF', label: 'WAN interface', help: 'Empty = detect automatically (ppp0 for PPPoE)' },
  { key: 'SCOPE_IP', label: 'Test mode: only this IP', help: 'Empty = whole network. Set a LAN client IP to try changes safely' },
]

export default function Settings() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Record<string, string>>('/settings') })
  const hosts = useQuery({ queryKey: ['hostlist'], queryFn: () => api<{ path: string; content: string }>('/hostlist') })
  const [vals, setVals] = useState<Record<string, string>>({})
  const [hostText, setHostText] = useState('')
  const [restart, setRestart] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (settings.data) setVals(settings.data)
  }, [settings.data])
  useEffect(() => {
    if (hosts.data) setHostText(hosts.data.content)
  }, [hosts.data])

  const changed = settings.data ? fields.filter((f) => (vals[f.key] ?? '') !== (settings.data[f.key] ?? '')) : []

  const save = async () => {
    setBusy(true)
    try {
      const values: Record<string, string> = {}
      changed.forEach((f) => (values[f.key] = vals[f.key] ?? ''))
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

  if (settings.isLoading) return <LinearProgress />
  if (settings.error) return <Alert severity="error">{(settings.error as Error).message}</Alert>

  return (
    <Stack spacing={3}>
      <FormControlLabel
        control={<Switch checked={restart} onChange={(e) => setRestart(e.target.checked)} />}
        label="Restart Zapret-Reloaded after saving"
      />
      <Section title="Firewall" subtitle="Which traffic is sent to Zapret-Reloaded">
        <Grid container spacing={2}>
          {fields.map((f) => (
            <Grid key={f.key} size={{ xs: 12, sm: 6 }}>
              <TextField
                label={f.label}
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
          <Button variant="contained" disabled={!changed.length || busy} onClick={save}>
            Save{changed.length ? ` (${changed.length})` : ''}
          </Button>
        </Box>
      </Section>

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
          <Button variant="contained" disabled={busy || hostText === (hosts.data?.content ?? '')} onClick={saveHosts}>
            Save list
          </Button>
          <Typography variant="body2" color="text.secondary">
            {hostText.split('\n').filter((l) => l.trim()).length} entries
          </Typography>
        </Stack>
      </Section>
      {busy && <LinearProgress />}
    </Stack>
  )
}
