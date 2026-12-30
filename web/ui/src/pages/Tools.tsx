import { useState } from 'react'
import { Button, LinearProgress, Stack, Tab, Tabs, TextField } from '@mui/material'
import SearchIcon from '@mui/icons-material/SearchRounded'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { LogBox, Mono, Section, toast } from '../components'

export default function Tools() {
  const [domain, setDomain] = useState('')
  const [checking, setChecking] = useState(false)
  const [output, setOutput] = useState('')
  const [src, setSrc] = useState('syslog')
  const logs = useQuery({
    queryKey: ['logs', src],
    queryFn: () => api<{ lines: string[] }>(`/logs?src=${src}`),
    refetchInterval: 10000,
  })

  const check = async (e: React.FormEvent) => {
    e.preventDefault()
    setChecking(true)
    setOutput('')
    try {
      const r = await api<{ output: string }>('/check', 'POST', { domain: domain.trim() })
      setOutput(r.output)
    } catch (err: any) {
      toast(err.message, 'error')
    } finally {
      setChecking(false)
    }
  }

  return (
    <Stack spacing={3}>
      <Section title="Check a site" subtitle="Find out why a site does not load: DNS, IP block, Cloudflare, TLS/DPI or the site itself">
        <Stack component="form" onSubmit={check} direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField size="small" label="Domain" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} fullWidth />
          <Button type="submit" variant="contained" startIcon={<SearchIcon />} disabled={checking || !domain.trim()} sx={{ px: 3 }}>
            Check
          </Button>
        </Stack>
        {checking && <LinearProgress sx={{ mt: 2 }} />}
        {output && (
          <Stack sx={{ mt: 2 }}>
            <Mono>{output}</Mono>
          </Stack>
        )}
      </Section>

      <Section
        title="Logs"
        action={
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => logs.refetch()}>
            Refresh
          </Button>
        }
      >
        <Tabs value={src} onChange={(_, v) => setSrc(v)} sx={{ mb: 2 }} variant="scrollable">
          <Tab value="syslog" label="Zapret-Reloaded" />
          <Tab value="ipfix" label="Site scanner" />
          <Tab value="scan" label="Last strategy scan" />
          <Tab value="update" label="Last update" />
        </Tabs>
        <LogBox lines={logs.data?.lines || []} height={420} />
      </Section>
    </Stack>
  )
}
