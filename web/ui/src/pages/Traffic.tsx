import { useMemo, useState } from 'react'
import {
  Alert, Box, Button, Chip, LinearProgress, List, ListItemButton, ListItemText, MenuItem, Paper,
  Select, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import PauseIcon from '@mui/icons-material/PauseRounded'
import PlayIcon from '@mui/icons-material/PlayArrowRounded'
import AddIcon from '@mui/icons-material/AddRounded'
import SearchIcon from '@mui/icons-material/SearchRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, fmtBytes, SiteDetectResult, TrafficResp } from '../api'
import { HelpTip, Tip, toast } from '../components'

type ProfileFilter = 'all' | 'main' | 'stubborn' | 'excluded' | 'direct'
type SortBy = 'bytes' | 'flows' | 'domain'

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

function outcomeMeta(o: SiteDetectResult['outcome']): { label: string; color: 'success' | 'info' | 'error' | 'warning' | 'default' } {
  switch (o) {
    case 'works':
      return { label: 'Works', color: 'success' }
    case 'fixed':
      return { label: 'Fixed by Zapret', color: 'info' }
    case 'blocked':
      return { label: 'Still blocked', color: 'error' }
    case 'broken':
      return { label: 'Broken by Zapret', color: 'warning' }
    case 'fake_dns':
      return { label: 'Fake DNS', color: 'warning' }
    case 'site_error':
      return { label: 'Site error', color: 'default' }
    default:
      return { label: 'Error', color: 'default' }
  }
}

function isIssueOutcome(o?: SiteDetectResult['outcome']): boolean {
  return o === 'blocked' || o === 'broken' || o === 'fake_dns'
}

function formatSource(src?: string): string {
  if (!src) return 'reverse DNS'
  const labels: Record<string, string> = {
    sni: 'Engine SNI',
    adguard: 'AdGuard Home',
    dnsmasq: 'dnsmasq',
    rdns: 'reverse DNS',
    conntrack: 'reverse DNS',
  }
  return src
    .split('+')
    .map((s) => labels[s] || s)
    .join(' + ')
}

export default function Traffic() {
  const qc = useQueryClient()
  const [webOnly, setWebOnly] = useState(true)
  const [live, setLive] = useState(true)
  const [selectedIp, setSelectedIp] = useState<string>('')
  const [filter, setFilter] = useState('')
  const [profileFilter, setProfileFilter] = useState<ProfileFilter>('all')
  const [domainsOnly, setDomainsOnly] = useState(false)
  const [stalledOnly, setStalledOnly] = useState(false)
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [sortBy, setSortBy] = useState<SortBy>('bytes')
  const [adding, setAdding] = useState('')
  const [checks, setChecks] = useState<Record<string, SiteDetectResult>>({})
  const [checkingDomain, setCheckingDomain] = useState('')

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

  const checkDomain = async (domain: string) => {
    setCheckingDomain(domain)
    try {
      const r = await api<SiteDetectResult>('/traffic/check', 'POST', { domain })
      setChecks((prev) => ({ ...prev, [domain]: r }))
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setCheckingDomain('')
    }
  }

  const openDiagnose = (domain: string) => {
    sessionStorage.setItem('zr-diagnose-domain', domain)
    window.location.hash = 'detector'
  }

  const allRows = traffic.data?.rows || []

  const deviceRows = useMemo(
    () => (selectedIp ? allRows.filter((r) => r.srcIp === selectedIp) : allRows),
    [allRows, selectedIp],
  )

  const counts = useMemo(() => {
    const c = { all: deviceRows.length, main: 0, stubborn: 0, excluded: 0, direct: 0, stalled: 0, issues: 0 }
    for (const r of deviceRows) {
      if (r.profile === 'main') c.main++
      else if (r.profile === 'stubborn') c.stubborn++
      else if (r.profile === 'excluded') c.excluded++
      else c.direct++
      if (r.stalled) c.stalled++
      if (r.domain && isIssueOutcome(checks[r.domain]?.outcome)) c.issues++
    }
    return c
  }, [deviceRows, checks])

  const hasActiveFilter =
    profileFilter !== 'all' || domainsOnly || stalledOnly || issuesOnly || filter.trim() !== ''

  const clearFilters = () => {
    setProfileFilter('all')
    setDomainsOnly(false)
    setStalledOnly(false)
    setIssuesOnly(false)
    setFilter('')
  }

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const filtered = deviceRows.filter((r) => {
      if (profileFilter !== 'all' && r.profile !== profileFilter) return false
      if (domainsOnly && !r.domain) return false
      if (stalledOnly && !r.stalled) return false
      if (issuesOnly && (!r.domain || !isIssueOutcome(checks[r.domain]?.outcome))) return false
      if (!q) return true
      const outcomeLabel = r.domain && checks[r.domain] ? outcomeMeta(checks[r.domain].outcome).label.toLowerCase() : ''
      return (
        r.domain.toLowerCase().includes(q) ||
        r.dstIp.includes(q) ||
        r.device.toLowerCase().includes(q) ||
        r.srcIp.includes(q) ||
        r.profile.includes(q) ||
        outcomeLabel.includes(q)
      )
    })
    return [...filtered].sort((a, b) => {
      if (sortBy === 'flows') {
        if (b.flows !== a.flows) return b.flows - a.flows
        return b.bytes - a.bytes
      }
      if (sortBy === 'domain') {
        const la = (a.domain || a.dstIp).toLowerCase()
        const lb = (b.domain || b.dstIp).toLowerCase()
        return la.localeCompare(lb)
      }
      if (b.bytes !== a.bytes) return b.bytes - a.bytes
      return b.packets - a.packets
    })
  }, [deviceRows, profileFilter, domainsOnly, stalledOnly, issuesOnly, filter, checks, sortBy])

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
              secondary={`${allRows.length} groups`}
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
            placeholder="Filter domain, IP, device, status…"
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
            <ToggleButton value="web">
              <Tip title="Show only HTTP/HTTPS traffic (ports 80 and 443) that Zapret-Reloaded handles.">
                <span>Web (80/443)</span>
              </Tip>
            </ToggleButton>
            <ToggleButton value="all">
              <Tip title="Show all active router connections across every TCP/UDP port.">
                <span>All</span>
              </Tip>
            </ToggleButton>
          </ToggleButtonGroup>
          <Tip title={live ? 'Auto-refreshing every 3 seconds — click to pause.' : 'Paused — click to resume live updates.'}>
            <Button
              size="small"
              variant="outlined"
              startIcon={live ? <PauseIcon /> : <PlayIcon />}
              onClick={() => setLive((v) => !v)}
            >
              {live ? 'Live' : 'Paused'}
            </Button>
          </Tip>
          <Tip title="Reload active connections right now.">
            <Button size="small" startIcon={<RefreshIcon />} onClick={() => traffic.refetch()}>
              Refresh
            </Button>
          </Tip>
        </Stack>

        {/* Filter & Sort bar */}
        <Stack
          direction="row"
          spacing={0.75}
          sx={{
            px: 2,
            py: 1.25,
            borderBottom: 1,
            borderColor: 'divider',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 0.75,
          }}
          useFlexGap
        >
          {(
            [
              { key: 'all', label: `All (${counts.all})`, color: 'default' as const, tip: 'Show all connection groups.' },
              { key: 'main', label: `Main (${counts.main})`, color: 'primary' as const, tip: 'Traffic using your main Zapret-Reloaded strategy.' },
              { key: 'stubborn', label: `Stubborn (${counts.stubborn})`, color: 'info' as const, tip: 'Traffic routed through your Stubborn sites multi-profile strategy.' },
              { key: 'excluded', label: `Excluded (${counts.excluded})`, color: 'warning' as const, tip: 'Traffic skipped because the domain is in your Excluded sites list.' },
              { key: 'direct', label: `Direct (${counts.direct})`, color: 'default' as const, tip: 'Connections bypassing Zapret-Reloaded (non-web ports or untouched in Autohostlist mode).' },
            ] as const
          ).map((pf) => (
            <Tip key={pf.key} title={pf.tip}>
              <Chip
                size="small"
                clickable
                color={profileFilter === pf.key ? pf.color : 'default'}
                variant={profileFilter === pf.key ? 'filled' : 'outlined'}
                label={pf.label}
                onClick={() => setProfileFilter(pf.key)}
              />
            </Tip>
          ))}

          <Box sx={{ width: '1px', height: 18, bgcolor: 'divider', mx: 0.5, display: { xs: 'none', sm: 'block' } }} />

          <Tip title="Hide raw IP-only rows and show only connections with a detected domain name.">
            <Chip
              size="small"
              clickable
              color={domainsOnly ? 'primary' : 'default'}
              variant={domainsOnly ? 'filled' : 'outlined'}
              label="Domains only"
              onClick={() => setDomainsOnly((v) => !v)}
            />
          </Tip>
          <Tip title="Connections sending outgoing packets with zero server replies (often blocked or throttled).">
            <Chip
              size="small"
              clickable
              color={stalledOnly || counts.stalled > 0 ? 'warning' : 'default'}
              variant={stalledOnly ? 'filled' : 'outlined'}
              label={`Stalled (${counts.stalled})`}
              onClick={() => setStalledOnly((v) => !v)}
            />
          </Tip>
          {(counts.issues > 0 || issuesOnly) && (
            <Tip title="Domains you checked inline that came back blocked, broken by Zapret, or fake DNS.">
              <Chip
                size="small"
                clickable
                color="error"
                variant={issuesOnly ? 'filled' : 'outlined'}
                label={`Issues (${counts.issues})`}
                onClick={() => setIssuesOnly((v) => !v)}
              />
            </Tip>
          )}

          <Box sx={{ flex: 1 }} />

          {hasActiveFilter && (
            <Button size="small" color="inherit" onClick={clearFilters}>
              Clear
            </Button>
          )}
          <Select
            size="small"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
            sx={{ minWidth: 120, '& .MuiSelect-select': { py: 0.5, fontSize: 13 } }}
          >
            <MenuItem value="bytes">Sort: Bytes</MenuItem>
            <MenuItem value="flows">Sort: Flows</MenuItem>
            <MenuItem value="domain">Sort: A–Z</MenuItem>
          </Select>
        </Stack>

        {traffic.isLoading && <LinearProgress />}
        {traffic.error && <Alert severity="error" sx={{ m: 2 }}>{(traffic.error as Error).message}</Alert>}

        <TableContainer sx={{ maxHeight: 560 }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell>Device</TableCell>
                <TableCell>Domain / Destination</TableCell>
                <TableCell>
                  Proto
                  <HelpTip title="Network protocol used (TCP or UDP)." />
                </TableCell>
                <TableCell>
                  Profile
                  <HelpTip title="Which Zapret-Reloaded rule handles this connection: Main, Stubborn, Excluded, or Direct." />
                </TableCell>
                <TableCell align="right">
                  Bytes
                  <HelpTip title="Total bytes transferred across grouped connections (hover a cell for packet counts)." />
                </TableCell>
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
              {rows.map((r, i) => {
                const res = r.domain ? checks[r.domain] : undefined
                const meta = res ? outcomeMeta(res.outcome) : undefined
                return (
                  <TableRow key={`${r.srcIp}-${r.proto}-${r.dstIp}-${r.dport}-${i}`} hover>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Tooltip title={r.srcIp}>
                        <Typography variant="body2" sx={{ fontWeight: 500 }}>{r.device}</Typography>
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                        <Typography variant="body2" sx={{ fontWeight: r.domain ? 600 : 400, wordBreak: 'break-all' }}>
                          {r.domain || r.dstIp}
                        </Typography>
                        {r.stalled && (
                          <Tooltip title={`Sent ${r.origPackets ?? 0} outgoing packets with 0 replies (${r.state || 'no reply'})`}>
                            <Chip size="small" color="warning" variant="outlined" label="Stalled (no reply)" />
                          </Tooltip>
                        )}
                        {res && meta && (
                          <Tooltip title={`${res.reason} — click for Deep Diagnostic`}>
                            <Chip
                              size="small"
                              clickable
                              color={meta.color}
                              label={meta.label}
                              onClick={() => openDiagnose(r.domain)}
                            />
                          </Tooltip>
                        )}
                      </Stack>
                      <Typography variant="caption" color="text.secondary">
                        {r.domain ? `${r.dstIp}:${r.dport}` : `:${r.dport}`} · {r.flows} {r.flows === 1 ? 'flow' : 'flows'}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Chip size="small" variant="outlined" label={r.proto} />
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Chip
                        size="small"
                        color={profileColor(r.profile)}
                        variant={r.profile === 'direct' ? 'outlined' : 'filled'}
                        label={r.profile.charAt(0).toUpperCase() + r.profile.slice(1)}
                      />
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      <Tooltip title={`${r.packets} packets (${r.origPackets ?? 0} out / ${r.replyPackets ?? 0} in)`}>
                        <span>{fmtBytes(r.bytes)}</span>
                      </Tooltip>
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {r.domain && (
                        <Stack direction="row" spacing={0.5} sx={{ justifyContent: 'flex-end' }}>
                          <Tip title="Tests this domain Direct vs Through Zapret-Reloaded inline.">
                            <Box component="span" sx={{ display: 'inline-flex' }}>
                              <Button
                                size="small"
                                startIcon={<SearchIcon />}
                                disabled={!!checkingDomain}
                                onClick={() => checkDomain(r.domain)}
                              >
                                {checkingDomain === r.domain ? 'Checking…' : 'Check'}
                              </Button>
                            </Box>
                          </Tip>
                          {r.profile !== 'stubborn' && (
                            <Tip title="Add to Stubborn sites (uses the stronger window-shrink strategy).">
                              <Box component="span" sx={{ display: 'inline-flex' }}>
                                <Button
                                  size="small"
                                  variant={res?.outcome === 'blocked' ? 'contained' : 'text'}
                                  startIcon={<AddIcon />}
                                  disabled={!!adding}
                                  onClick={() => addToList(r.domain, 'stubborn')}
                                >
                                  Stubborn
                                </Button>
                              </Box>
                            </Tip>
                          )}
                          {r.profile !== 'excluded' && (
                            <Tip title="Add to Excluded sites (Zapret-Reloaded will leave this domain untouched).">
                              <Box component="span" sx={{ display: 'inline-flex' }}>
                                <Button
                                  size="small"
                                  color={res?.outcome === 'broken' ? 'warning' : 'inherit'}
                                  variant={res?.outcome === 'broken' ? 'outlined' : 'text'}
                                  disabled={!!adding}
                                  onClick={() => addToList(r.domain, 'exclude')}
                                >
                                  Exclude
                                </Button>
                              </Box>
                            </Tip>
                          )}
                        </Stack>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>

        <Box sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary">
            Source: conntrack + {formatSource(traffic.data?.source)} · Showing {rows.length} of {deviceRows.length} groups · Click Check on any domain to test Direct vs Zapret
          </Typography>
        </Box>
      </Paper>
    </Stack>
  )
}
