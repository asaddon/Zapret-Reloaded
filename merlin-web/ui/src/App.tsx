import { useEffect, useState } from 'react'
import {
  AppBar, Box, CircularProgress, Container, IconButton, Tab, Tabs, Toolbar, Tooltip, Typography, useMediaQuery, useTheme,
} from '@mui/material'
import DashboardIcon from '@mui/icons-material/SpaceDashboardOutlined'
import TuneIcon from '@mui/icons-material/TuneOutlined'
import SettingsIcon from '@mui/icons-material/SettingsOutlined'
import BuildIcon from '@mui/icons-material/BuildOutlined'
import InfoIcon from '@mui/icons-material/InfoOutlined'
import LogoutIcon from '@mui/icons-material/Logout'
import DarkIcon from '@mui/icons-material/DarkModeOutlined'
import LightIcon from '@mui/icons-material/LightModeOutlined'
import ShieldIcon from '@mui/icons-material/ShieldOutlined'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import Login from './Login'
import Dashboard from './pages/Dashboard'
import Strategy from './pages/Strategy'
import Settings from './pages/Settings'
import Tools from './pages/Tools'
import System from './pages/System'

const tabs = [
  { key: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { key: 'strategy', label: 'Strategy', icon: <TuneIcon /> },
  { key: 'settings', label: 'Settings', icon: <SettingsIcon /> },
  { key: 'tools', label: 'Tools', icon: <BuildIcon /> },
  { key: 'system', label: 'System', icon: <InfoIcon /> },
]

function currentTab() {
  const h = window.location.hash.replace('#', '')
  return tabs.some((t) => t.key === h) ? h : 'dashboard'
}

export default function App({ mode, toggleMode }: { mode: string; toggleMode: () => void }) {
  const qc = useQueryClient()
  const theme = useTheme()
  const narrow = useMediaQuery(theme.breakpoints.down('sm'))
  const [tab, setTab] = useState(currentTab())
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ user: string }>('/me'), retry: false })

  useEffect(() => {
    const onHash = () => setTab(currentTab())
    const onLogout = () => qc.setQueryData(['me'], null)
    window.addEventListener('hashchange', onHash)
    window.addEventListener('z2-logout', onLogout)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('z2-logout', onLogout)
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
    qc.clear()
    qc.setQueryData(['me'], null)
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar position="sticky" color="inherit" elevation={0} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar sx={{ gap: 1 }}>
          <ShieldIcon color="primary" />
          <Typography variant="h6" sx={{ fontWeight: 700 }}>
            zapret2
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ display: { xs: 'none', sm: 'block' } }}>
            for Asuswrt-Merlin
          </Typography>
          <Box sx={{ flex: 1 }} />
          <Tooltip title={mode === 'dark' ? 'Light mode' : 'Dark mode'}>
            <IconButton onClick={toggleMode}>{mode === 'dark' ? <LightIcon /> : <DarkIcon />}</IconButton>
          </Tooltip>
          <Tooltip title={`Log out ${me.data.user}`}>
            <IconButton onClick={logout}>
              <LogoutIcon />
            </IconButton>
          </Tooltip>
        </Toolbar>
        <Tabs
          value={tab}
          onChange={(_, v) => (window.location.hash = v)}
          variant={narrow ? 'scrollable' : 'standard'}
          centered={!narrow}
          scrollButtons="auto"
        >
          {tabs.map((t) => (
            <Tab key={t.key} value={t.key} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </AppBar>
      <Container maxWidth="lg" sx={{ py: 3 }}>
        {tab === 'dashboard' && <Dashboard />}
        {tab === 'strategy' && <Strategy />}
        {tab === 'settings' && <Settings />}
        {tab === 'tools' && <Tools />}
        {tab === 'system' && <System />}
      </Container>
    </Box>
  )
}
