import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material'
import ShieldIcon from '@mui/icons-material/ShieldOutlined'
import { api } from './api'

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
      <Card sx={{ width: '100%', maxWidth: 380 }} variant="outlined">
        <CardContent sx={{ p: 4 }}>
          <Stack component="form" onSubmit={submit} spacing={2.5}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <ShieldIcon color="primary" fontSize="large" />
              <Box>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>Zapret-Reloaded</Typography>
                <Typography variant="body2" color="text.secondary">Sign in to the dashboard</Typography>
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
