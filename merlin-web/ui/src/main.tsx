import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { Toaster } from './components'

const qc = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 2000 } },
})

function Root() {
  const [mode, setMode] = useState<'light' | 'dark'>(
    (localStorage.getItem('z2-theme') as 'light' | 'dark') || 'dark',
  )
  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          mode,
          primary: { main: mode === 'dark' ? '#4fc3f7' : '#0277bd' },
          secondary: { main: '#ab47bc' },
          ...(mode === 'dark' ? { background: { default: '#0f1218', paper: '#171b23' } } : {}),
        },
        shape: { borderRadius: 10 },
        typography: { fontFamily: 'Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif' },
        components: {
          MuiCard: { styleOverrides: { root: { backgroundImage: 'none' } } },
          MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: { root: { textTransform: 'none' } } },
          MuiTab: { styleOverrides: { root: { textTransform: 'none', minHeight: 56 } } },
        },
      }),
    [mode],
  )
  const toggle = () => {
    const m = mode === 'dark' ? 'light' : 'dark'
    localStorage.setItem('z2-theme', m)
    setMode(m)
  }
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <QueryClientProvider client={qc}>
        <App mode={mode} toggleMode={toggle} />
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
