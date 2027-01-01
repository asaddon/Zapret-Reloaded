import { useState } from 'react'
import { Alert, Box, Button, Chip, LinearProgress, Stack, TextField, Typography } from '@mui/material'
import UpdateIcon from '@mui/icons-material/SystemUpdateAltRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Status } from '../api'
import { LogBox, Section, Tip, toast } from '../components'

interface UpdateState {
  installed: string
  latest?: string
  error?: string
  running: boolean
  log: string[]
}

export default function System() {
  const qc = useQueryClient()
  const [checkNow, setCheckNow] = useState(true)
  const st = useQuery({ queryKey: ['status'], queryFn: () => api<Status>('/status') })
  const upd = useQuery({
    queryKey: ['update', checkNow],
    queryFn: () => api<UpdateState>(`/update${checkNow ? '?check=1' : ''}`),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : false),
  })
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })

  const update = async () => {
    try {
      await api('/update', 'POST')
      toast('Update started', 'info')
      setCheckNow(false)
      qc.invalidateQueries({ queryKey: ['update'] })
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  const changePw = async (e: React.FormEvent) => {
    e.preventDefault()
    if (pw.next !== pw.confirm) return toast('New passwords do not match', 'error')
    try {
      await api('/password', 'POST', { current: pw.current, new: pw.next })
      toast('Password changed, please sign in again')
      setTimeout(() => window.location.reload(), 1200)
    } catch (err: any) {
      toast(err.message, 'error')
    }
  }

  const u = upd.data
  const hasUpdate = u?.latest && u.installed && u.latest !== u.installed

  return (
    <Stack spacing={3}>
      <Section title="Updates" subtitle="Check for and install new Zapret-Reloaded releases">
        {upd.isLoading && <LinearProgress />}
        {u && (
          <Stack spacing={2}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }} useFlexGap>
              <Typography>Installed</Typography>
              <Tip title="Release currently installed on this router.">
                <Chip label={u.installed || 'unknown'} />
              </Tip>
              {u.latest && (
                <>
                  <Typography>Latest</Typography>
                  <Tip title="Newest release published on GitHub for Zapret-Reloaded.">
                    <Chip label={u.latest} color={hasUpdate ? 'warning' : 'success'} />
                  </Tip>
                </>
              )}
              <Box sx={{ flex: 1 }} />
              <Tip title={hasUpdate ? 'Downloads and installs the new release while keeping your config and lists.' : 'You are already running the latest published release.'}>
                <Box component="span" sx={{ display: 'inline-flex' }}>
                  <Button
                    variant={hasUpdate ? 'contained' : 'outlined'}
                    startIcon={<UpdateIcon />}
                    disabled={u.running || !hasUpdate}
                    onClick={update}
                  >
                    {u.running ? 'Updating…' : hasUpdate ? `Update to ${u.latest}` : 'Up to date'}
                  </Button>
                </Box>
              </Tip>
            </Stack>
            {u.error && <Alert severity="warning">{u.error}</Alert>}
            {u.running && <LinearProgress />}
            {!!(u.log || []).length && <LogBox lines={u.log} height={200} />}
          </Stack>
        )}
      </Section>

      <Section title="About">
        <Stack spacing={0.5}>
          <Typography>Router: {st.data?.router.model} · firmware {st.data?.router.firmware}</Typography>
          <Typography>Dashboard: {st.data?.webVersion}</Typography>
          <Typography>
            Source:{' '}
            <a href="https://github.com/asaddon/Zapret-Reloaded" target="_blank" rel="noreferrer">
              asaddon/Zapret-Reloaded
            </a>{' '}
            · upstream engine by bol-van (MIT)
          </Typography>
        </Stack>
      </Section>

      <Section title="Change password">
        <Stack component="form" onSubmit={changePw} spacing={2} sx={{ maxWidth: 400 }}>
          <TextField size="small" type="password" label="Current password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <TextField size="small" type="password" label="New password (min 6)" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          <TextField size="small" type="password" label="Repeat new password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          <Box>
            <Button type="submit" variant="contained" disabled={!pw.current || pw.next.length < 6}>
              Change password
            </Button>
          </Box>
        </Stack>
      </Section>
    </Stack>
  )
}
