import { useEffect, useState } from 'react'
import {
  AppBar, Box, Chip, CircularProgress, Container, Drawer, IconButton, List, ListItemButton,
  ListItemIcon, ListItemText, Stack, Toolbar, Tooltip, Typography, useMediaQuery, useTheme,
} from '@mui/material'
import DashboardIcon from '@mui/icons-material/SpaceDashboardOutlined'
import TuneIcon from '@mui/icons-material/TuneOutlined'
import SettingsIcon from '@mui/icons-material/SettingsOutlined'
import DescriptionIcon from '@mui/icons-material/DescriptionOutlined'
import InfoIcon from '@mui/icons-material/InfoOutlined'
import TroubleshootIcon from '@mui/icons-material/TroubleshootOutlined'
import HubIcon from '@mui/icons-material/HubOutlined'
import HealthIcon from '@mui/icons-material/HealthAndSafetyOutlined'
import LogoutIcon from '@mui/icons-material/Logout'
import DarkIcon from '@mui/icons-material/DarkModeOutlined'
import LightIcon from '@mui/icons-material/LightModeOutlined'
import ShieldIcon from '@mui/icons-material/ShieldOutlined'
import MenuIcon from '@mui/icons-material/MenuRounded'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeftRounded'
import ChevronRightIcon from '@mui/icons-material/ChevronRightRounded'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, Status } from './api'
import { Tip } from './components'
import Login from './Login'
import Dashboard from './pages/Dashboard'
import Strategy from './pages/Strategy'
import Detector from './pages/Detector'
import Traffic from './pages/Traffic'
import Watchdog from './pages/Watchdog'
import Settings from './pages/Settings'
import Tools from './pages/Tools'
import System from './pages/System'
import { zrTokens } from './theme'

const tabs = [
  { key: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { key: 'strategy', label: 'Strategy', icon: <TuneIcon /> },
  { key: 'detector', label: 'Detector', icon: <TroubleshootIcon /> },
  { key: 'traffic', label: 'Traffic', icon: <HubIcon /> },
  { key: 'watchdog', label: 'Watchdog', icon: <HealthIcon /> },
  { key: 'settings', label: 'Settings', icon: <SettingsIcon /> },
  { key: 'logs', label: 'Logs', icon: <DescriptionIcon /> },
  { key: 'system', label: 'System', icon: <InfoIcon /> },
]

const DRAWER_OPEN = 236
const DRAWER_COLLAPSED = 68

function currentTab() {
  const h = window.location.hash.replace('#', '')
  if (h === 'tools') return 'logs'
  return tabs.some((t) => t.key === h) ? h : 'dashboard'
}

export default function App({ mode, toggleMode }: { mode: string; toggleMode: () => void }) {
  const qc = useQueryClient()
  const theme = useTheme()
  const isDark = mode === 'dark'
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))
  const [tab, setTab] = useState(currentTab())
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('zr-sidebar') === 'collapsed')

  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ user: string }>('/me'), retry: false })
  const st = useQuery({
    queryKey: ['status'],
    queryFn: () => api<Status>('/status'),
    refetchInterval: 10000,
    enabled: !!me.data,
  })

  useEffect(() => {
    const onHash = () => setTab(currentTab())
    const onLogout = () => {
      qc.setQueryData(['me'], null)
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('zr-logout', onLogout)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('zr-logout', onLogout)
    }
  }, [qc])

  if (me.isLoading) {
    return (
      <Box sx={{ display: 'grid', placeItems: 'center', height: '100vh' }}>
        <CircularProgress />
      </Box>
    )
  }
  if (!me.data) return <Login onLogin={() => qc.invalidateQueries()} />

  const logout = async () => {
    await api('/logout', 'POST').catch(() => {})
    qc.setQueryData(['me'], null)
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
  }

  const toggleSidebar = () => {
    setCollapsed((prev) => {
      const next = !prev
      localStorage.setItem('zr-sidebar', next ? 'collapsed' : 'open')
      return next
    })
  }

  const navTo = (key: string) => {
    window.location.hash = key
    if (isMobile) setMobileOpen(false)
  }

  const drawerWidth = isMobile ? DRAWER_OPEN : collapsed ? DRAWER_COLLAPSED : DRAWER_OPEN
  const mini = !isMobile && collapsed
  const running = !!st.data?.running
  const stubbornCount = st.data?.stubbornCount ?? 0
  const activeTab = tabs.find((t) => t.key === tab) || tabs[0]
  const activeNavBg = isDark ? zrTokens.dark.activeNav : zrTokens.light.activeNav

  const sidebarContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Brand */}
      <Box
        sx={{
          height: 58,
          px: mini ? 0 : 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: mini ? 'center' : 'flex-start',
          gap: 1.5,
          borderBottom: 1,
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <Box
          sx={{
            width: 34,
            height: 34,
            borderRadius: 2,
            background: zrTokens.gradients.logo,
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
            color: '#1a0e15',
            boxShadow: isDark ? '0 0 18px rgba(201, 51, 127, 0.35)' : undefined,
          }}
        >
          <ShieldIcon sx={{ fontSize: 20 }} />
        </Box>
        {!mini && (
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle1" noWrap sx={{ fontWeight: 700, lineHeight: 1.15 }}>
              Zapret-Reloaded
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', lineHeight: 1.2 }}>
              {st.data?.version || 'Dashboard'}
            </Typography>
          </Box>
        )}
      </Box>

      {/* Navigation */}
      <List sx={{ px: 1, py: 1.5, flex: 1 }}>
        {tabs.map((t) => {
          const selected = tab === t.key
          const showScanDot = t.key === 'strategy' && !!st.data?.scanRunning
          const showStubbornBadge = t.key === 'settings' && stubbornCount > 0 && !mini
          const btn = (
            <ListItemButton
              key={t.key}
              selected={selected}
              onClick={() => navTo(t.key)}
              sx={{
                borderRadius: 1.5,
                mb: 0.5,
                px: mini ? 0 : 1.5,
                py: 1,
                justifyContent: mini ? 'center' : 'flex-start',
                position: 'relative',
                '&.Mui-selected': {
                  bgcolor: activeNavBg,
                  '&:hover': { bgcolor: activeNavBg },
                  '&::before': {
                    content: '""',
                    position: 'absolute',
                    left: 0,
                    top: 8,
                    bottom: 8,
                    width: 3,
                    borderRadius: 2,
                    bgcolor: 'secondary.main',
                  },
                },
              }}
            >
              <ListItemIcon
                sx={{
                  minWidth: mini ? 0 : 36,
                  justifyContent: 'center',
                  color: selected ? 'secondary.main' : 'text.secondary',
                  position: 'relative',
                }}
              >
                {t.icon}
                {showScanDot && (
                  <Box
                    sx={{
                      position: 'absolute',
                      top: -1,
                      right: mini ? -2 : 4,
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      bgcolor: 'warning.main',
                    }}
                  />
                )}
              </ListItemIcon>
              {!mini && (
                <ListItemText
                  primary={t.label}
                  slotProps={{
                    primary: {
                      fontWeight: selected ? 600 : 500,
                      fontSize: 14,
                    },
                  }}
                />
              )}
              {showStubbornBadge && (
                <Tip title={`${stubbornCount} stubborn ${stubbornCount === 1 ? 'site' : 'sites'} using multi-profile`} placement="right">
                  <Chip size="small" label={stubbornCount} color="info" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                </Tip>
              )}
            </ListItemButton>
          )
          return mini ? (
            <Tooltip key={t.key} title={t.label} placement="right">
              {btn}
            </Tooltip>
          ) : (
            btn
          )
        })}
      </List>

      {/* Footer status & collapse toggle */}
      <Box sx={{ p: 1.25, borderTop: 1, borderColor: 'divider', flexShrink: 0 }}>
        {!mini && st.data && (
          <Box
            sx={{
              mb: isMobile ? 0 : 1,
              px: 1.25,
              py: 1,
              borderRadius: 1.5,
              bgcolor: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(158, 28, 96, 0.04)',
              border: 1,
              borderColor: 'divider',
            }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Box
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  bgcolor: running ? 'success.main' : 'error.main',
                  boxShadow: running ? '0 0 8px rgba(102, 187, 106, 0.8)' : undefined,
                  flexShrink: 0,
                }}
              />
              <Typography variant="caption" sx={{ fontWeight: 600 }}>
                {running ? 'Running' : 'Stopped'}
              </Typography>
            </Stack>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', mt: 0.25 }}>
              {st.data.router.model || 'Router'} · {st.data.router.firmware || '?'}
            </Typography>
          </Box>
        )}
        {!isMobile && (
          <Box sx={{ display: 'flex', justifyContent: mini ? 'center' : 'flex-end' }}>
            <Tooltip title={mini ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
              <IconButton size="small" onClick={toggleSidebar}>
                {mini ? <ChevronRightIcon /> : <ChevronLeftIcon />}
              </IconButton>
            </Tooltip>
          </Box>
        )}
      </Box>
    </Box>
  )

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      {/* 3px signature top gradient strip */}
      <Box
        sx={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: 3,
          background: zrTokens.gradients.topBar,
          zIndex: (t) => t.zIndex.drawer + 2,
        }}
      />

      {/* Sidebar */}
      {isMobile ? (
        <Drawer
          variant="temporary"
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          ModalProps={{ keepMounted: true }}
          sx={{ '& .MuiDrawer-paper': { width: DRAWER_OPEN, pt: '3px' } }}
        >
          {sidebarContent}
        </Drawer>
      ) : (
        <Drawer
          variant="permanent"
          sx={{
            width: drawerWidth,
            flexShrink: 0,
            transition: 'width 180ms ease',
            '& .MuiDrawer-paper': {
              width: drawerWidth,
              overflowX: 'hidden',
              pt: '3px',
              transition: 'width 180ms ease',
            },
          }}
        >
          {sidebarContent}
        </Drawer>
      )}

      {/* Main area */}
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', pt: '3px' }}>
        <AppBar
          position="sticky"
          color="inherit"
          elevation={0}
          sx={{
            top: 3,
            bgcolor: isDark ? 'rgba(20, 11, 16, 0.85)' : 'rgba(250, 246, 248, 0.88)',
            backdropFilter: 'blur(10px)',
            borderBottom: 1,
            borderColor: 'divider',
          }}
        >
          <Toolbar sx={{ minHeight: '58px !important', height: 58, gap: 1 }}>
            {isMobile && (
              <IconButton edge="start" onClick={() => setMobileOpen(true)}>
                <MenuIcon />
              </IconButton>
            )}
            <Typography variant="h6" sx={{ fontWeight: 700 }}>
              {activeTab.label}
            </Typography>
            <Box sx={{ flex: 1 }} />
            {st.data && (
              <Chip
                size="small"
                clickable
                onClick={() => navTo('dashboard')}
                variant="outlined"
                color={running ? 'success' : 'error'}
                label={
                  <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                    <Box
                      sx={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        bgcolor: running ? 'success.main' : 'error.main',
                      }}
                    />
                    <span>{running ? 'Running' : 'Stopped'}</span>
                  </Stack>
                }
              />
            )}
            <Tooltip arrow enterTouchDelay={0} leaveTouchDelay={4000} title={isDark ? 'Light mode' : 'Dark mode'}>
              <IconButton onClick={toggleMode} size="small">
                {isDark ? <LightIcon /> : <DarkIcon />}
              </IconButton>
            </Tooltip>
            <Tooltip arrow enterTouchDelay={0} leaveTouchDelay={4000} title={`Log out ${me.data.user}`}>
              <IconButton onClick={logout} size="small">
                <LogoutIcon />
              </IconButton>
            </Tooltip>
          </Toolbar>
        </AppBar>

        <Container maxWidth="lg" sx={{ py: 3, flex: 1 }}>
          {tab === 'dashboard' && <Dashboard />}
          {tab === 'strategy' && <Strategy />}
          {tab === 'detector' && <Detector />}
          {tab === 'traffic' && <Traffic />}
          {tab === 'watchdog' && <Watchdog />}
          {tab === 'settings' && <Settings />}
          {tab === 'logs' && <Tools />}
          {tab === 'system' && <System />}
        </Container>
      </Box>
    </Box>
  )
}
