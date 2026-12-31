import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CssBaseline, ThemeProvider } from '@mui/material'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { Toaster } from './components'
import { buildTheme } from './theme'

const qc = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 2000 } },
})

function Root() {
  const [mode, setMode] = useState<'light' | 'dark'>(
    (localStorage.getItem('zr-theme') as 'light' | 'dark') || 'dark',
  )
  const theme = useMemo(() => buildTheme(mode), [mode])
  const toggle = () => {
    const m = mode === 'dark' ? 'light' : 'dark'
    localStorage.setItem('zr-theme', m)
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
