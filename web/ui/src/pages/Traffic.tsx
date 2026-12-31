import { useMemo, useState } from 'react'
import {
  Alert, Box, Button, Chip, LinearProgress, List, ListItemButton, ListItemText, Paper, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, ToggleButton,
  ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import PauseIcon from '@mui/icons-material/PauseRounded'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import AddIcon from '@mui/icons-material/AddRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, fmtBytes, TrafficResp } from '../api'
import { toast } from '../components'

function profileColor(p: string): 'primary' | 'info' | 'warning' | 'default' {
  switch (p) {
    case 'main':
      return 'primary'
    case 'stubborn':
      return 'info'
    case 'excluded':
      return 'warning'
    default:
      return 'default'
  }
}

export default function Traffic() {
  const qc = useQueryClient()
  const [webOnly, setWebOnly] = useState(true)
  const [live, setLive] = useState(true)
  const [selectedIp, setSelectedIp] = useState<string>('')
  const [filter, setFilter] = useState('')
  const [adding, setAdding] = useState('')

  const traffic = useQuery({
    queryKey: ['traffic', webOnly],
    queryFn: () => api<TrafficResp>(`/traffic${webOnly ? '' : '?all=1'}`),
    refetchInterval: live ? 3000 : false,
  })

  const addToList = async (domain: string, list: 'stubborn' | 'exclude') => {
    const key = `${domain}:${list}`
    setAdding(key)
    try {
      const r = await api<{ added: boolean }>('/traffic/list', 'POST', { domain, list })
      toast(r.added ? `Added ${domain} to ${list} list` : `${domain} is already in ${list} list`, r.added ? 'success' : 'info')
      qc.invalidateQueries({ queryKey: ['traffic'] })
      qc.invalidateQueries({ queryKey: ['status'] })
      qc.invalidateQueries({ queryKey: ['stubborn'] })
      qc.invalidateQueries({ queryKey: ['hostlist'] })
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setAdding('')
    }
  }

  const rows = useMemo(() => {
    const all = traffic.data?.rows || []
    const q = filter.trim().toLowerCase()
    return all.filter((r) => {
      if (selectedIp && r.srcIp !== selectedIp) return false
      if (!q) return true
      return (
        r.domain.toLowerCase().includes(q) ||
        r.dstIp.includes(q) ||
        r.device.toLowerCase().includes(q) ||
        r.srcIp.includes(q) ||
        r.profile.includes(q)
      )
    })
  }, [traffic.data?.rows, selectedIp, filter])

  const devices = traffic.data?.devices || []

  return (
    <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ alignItems: 'flex-start' }}>
      {/* Left Devices pane */}
      <Paper variant="outlined" sx={{ width: { xs: '100%', md: 230 }, flexShrink: 0, overflow: 'hidden' }}>
        <Box sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            Devices ({devices.length})
          </Typography>
        </Box>
        <List dense disablePadding sx={{ maxHeight: { xs: 180, md: 560 }, overflow: 'auto' }}>
          <ListItemButton selected={selectedIp === ''} onClick={() => setSelectedIp('')}>
            <ListItemText
              primary="All devices"
              secondary={`${(traffic.data?.rows || []).length} groups`}
              slotProps={{ primary: { fontWeight: selectedIp === '' ? 600 : 400 } }}
            />
          </ListItemButton>
          {devices.map((d) => (
            <ListItemButton key={d.ip} selected={selectedIp === d.ip} onClick={() => setSelectedIp(d.ip)}>
              <ListItemText
                primary={d.name}
                secondary={`${d.flows} flows · ${fmtBytes(d.bytes)}`}
                slotProps={{
                  primary: { noWrap: true, fontWeight: selectedIp === d.ip ? 600 : 400 },
                  secondary: { noWrap: true },
                }}
              />
            </ListItemButton>
          ))}
        </List>
      </Paper>

      {/* Main Connections table */}
      <Paper variant="outlined" sx={{ flex: 1, minWidth: 0, overflow: 'hidden', width: '100%' }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1.25}
          sx={{ p: 2, borderBottom: 1, borderColor: 'divider', alignItems: { sm: 'center' }, flexWrap: 'wrap' }}
          useFlexGap
        >
          <TextField
            size="small"
            placeholder="Filter domain, IP, device…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            sx={{ minWidth: 200, flex: 1 }}
          />
          <ToggleButtonGroup
            size="small"
            exclusive
            value={webOnly ? 'web' : 'all'}
            onChange={(_, v) => v && setWebOnly(v === 'web')}
          >
            <ToggleButton value="web">Web (80/443)</ToggleButton>
            <ToggleButton value="all">All</ToggleButton>
          </ToggleButtonGroup>
          <Button
            size="small"
            variant="outlined"
            startIcon={live ? <PauseIcon /> : <PlayIcon />}
            onClick={() => setLive((v) => !v)}
          >
            {live ? 'Live' : 'Paused'}
          </Button>
          <Button size="small" startIcon={<RefreshIcon />} onClick={() => traffic.refetch()}>
            Refresh
          </Button>
        </Stack>

        {traffic.isLoading && <LinearProgress />}
        {traffic.error && <Alert severity="error" sx={{ m: 2 }}>{(traffic.error as Error).message}</Alert>}

        <TableContainer sx={{ maxHeight: 560 }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell>Device</TableCell>
                <TableCell>Domain / Destination</TableCell>
                <TableCell>Proto</TableCell>
                <TableCell>Profile</TableCell>
                <TableCell align="right">Bytes</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {!rows.length && !traffic.isLoading && (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                    <Typography variant="body2" color="text.secondary">
                      No matching active connections.
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
              {rows.map((r, i) => (
                <TableRow key={`${r.srcIp}-${r.proto}-${r.dstIp}-${r.dport}-${i}`} hover>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    <Tooltip title={r.srcIp}>
                      <Typography variant="body2" sx={{ fontWeight: 500 }}>{r.device}</Typography>
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontWeight: r.domain ? 600 : 400, wordBreak: 'break-all' }}>
                      {r.domain || r.dstIp}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {r.domain ? `${r.dstIp}:${r.dport}` : `:${r.dport}`} · {r.flows} {r.flows === 1 ? 'flow' : 'flows'}
                    </Typography>
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    <Chip size="small" variant="outlined" label={r.proto} />
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    <Chip size="small" color={profileColor(r.profile)} variant={r.profile === 'other' ? 'outlined' : 'filled'} label={r.profile} />
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    <Tooltip title={`${r.packets} packets`}>
                      <span>{fmtBytes(r.bytes)}</span>
                    </Tooltip>
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {r.domain && r.profile !== 'stubborn' && r.profile !== 'excluded' && (
                      <Stack direction="row" spacing={0.5} sx={{ justifyContent: 'flex-end' }}>
                        <Button
                          size="small"
                          startIcon={<AddIcon />}
                          disabled={!!adding}
                          onClick={() => addToList(r.domain, 'stubborn')}
                        >
                          Stubborn
                        </Button>
                        <Button
                          size="small"
                          color="inherit"
                          disabled={!!adding}
                          onClick={() => addToList(r.domain, 'exclude')}
                        >
                          Exclude
                        </Button>
                      </Stack>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        <Box sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary">
            Source: conntrack + {traffic.data?.source === 'adguard' ? 'AdGuard Home DNS log' : 'reverse DNS'} · Showing {rows.length} groups
          </Typography>
        </Box>
      </Paper>
    </Stack>
  )
}
