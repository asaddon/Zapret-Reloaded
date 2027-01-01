import { useState } from 'react'
import { Box, Button, Stack, Tab, Tabs } from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import DeleteIcon from '@mui/icons-material/DeleteOutlineRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { LogBox, Section, Tip, toast } from '../components'

export default function Tools() {
  const qc = useQueryClient()
  const [clearing, setClearing] = useState(false)
  const [src, setSrc] = useState('syslog')
  const logs = useQuery({
    queryKey: ['logs', src],
    queryFn: () => api<{ lines: string[] }>(`/logs?src=${src}`),
    refetchInterval: 10000,
  })

  const clearLog = async () => {
    setClearing(true)
    try {
      await api(`/logs?src=${src}`, 'DELETE')
      qc.invalidateQueries({ queryKey: ['logs', src] })
      qc.invalidateQueries({ queryKey: ['update'] })
      toast('Log cleared')
    } catch (err: any) {
      toast(err.message, 'error')
    } finally {
      setClearing(false)
    }
  }

  return (
    <Section
      title="Logs"
      subtitle="Service events, strategy changes, Watchdog alerts, scans, and update history."
      action={
        <Stack direction="row" spacing={1}>
          <Tip title="Clears the currently selected log file.">
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <Button
                size="small"
                color="inherit"
                startIcon={<DeleteIcon />}
                disabled={clearing || !(logs.data?.lines?.length)}
                onClick={clearLog}
              >
                Clear
              </Button>
            </Box>
          </Tip>
          <Tip title="Fetches the latest log entries.">
            <Button size="small" startIcon={<RefreshIcon />} onClick={() => logs.refetch()}>
              Refresh
            </Button>
          </Tip>
        </Stack>
      }
    >
      <Tabs value={src} onChange={(_, v) => setSrc(v)} sx={{ mb: 2 }} variant="scrollable">
        <Tab value="syslog" label={<Tip title="Service starts, strategy changes, Watchdog actions, and scan summaries."><span>Zapret-Reloaded</span></Tip>} />
        <Tab value="scan" label={<Tip title="Output from the most recent Deep Scan (blockcheck2)."><span>Last strategy scan</span></Tip>} />
        <Tab value="update" label={<Tip title="Output from the most recent release update."><span>Last update</span></Tip>} />
      </Tabs>
      <LogBox lines={logs.data?.lines || []} height={520} />
    </Section>
  )
}
