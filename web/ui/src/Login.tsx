import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material'
import ShieldIcon from '@mui/icons-material/ShieldOutlined'
import { api } from './api'
import { zrTokens } from './theme'

export default function Login({ onLogin }: { onLogin: () => void }) {
  const [user, setUser] = useState('admin')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/login', 'POST', { user, password })
      onLogin()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box sx={{ display: 'grid', placeItems: 'center', minHeight: '100vh', p: 2 }}>
      <Card
        variant="outlined"
        sx={{
          width: '100%',
          maxWidth: 390,
          overflow: 'hidden',
          boxShadow: '0 8px 40px rgba(158, 28, 96, 0.22)',
        }}
      >
        <Box sx={{ height: 3, background: zrTokens.gradients.topBar }} />
        <CardContent sx={{ p: 4 }}>
          <Stack component="form" onSubmit={submit} spacing={2.5}>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
              <Box
                sx={{
                  width: 44,
                  height: 44,
                  borderRadius: 2.5,
                  background: zrTokens.gradients.logo,
                  display: 'grid',
                  placeItems: 'center',
                  color: '#1a0e15',
                  flexShrink: 0,
                  boxShadow: '0 0 20px rgba(201, 51, 127, 0.35)',
                }}
              >
                <ShieldIcon fontSize="medium" />
              </Box>
              <Box>
                <Typography variant="h5" sx={{ fontWeight: 700, lineHeight: 1.15 }}>
                  Zapret-Reloaded
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Sign in to the dashboard
                </Typography>
              </Box>
            </Stack>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField label="Username" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" fullWidth />
            <TextField
              label="Password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              fullWidth
            />
            <Button type="submit" variant="contained" size="large" disabled={busy || !password}>
              Sign in
            </Button>
          </Stack>
        </CardContent>
      </Card>
    </Box>
  )
}
