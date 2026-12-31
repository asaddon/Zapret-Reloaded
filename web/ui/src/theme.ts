import { createTheme } from '@mui/material'

export const zrTokens = {
  gradients: {
    topBar: 'linear-gradient(90deg, #561530 0%, #9e1c60 50%, #f5ad18 100%)',
    logo: 'linear-gradient(135deg, #f5ad18 0%, #c9337f 100%)',
    scrollbar: 'linear-gradient(180deg, #c9337f 0%, #811844 50%, #561530 100%)',
    scrollbarHover: 'linear-gradient(180deg, #f5ad18 0%, #c9337f 50%, #811844 100%)',
    vignette: 'radial-gradient(ellipse 80% 45% at 50% -10%, rgba(158, 28, 96, 0.24), transparent 70%)',
  },
  dark: {
    bg: '#140b10',
    paper: '#1d1017',
    rail: '#11080d',
    well: '#0e060a',
    divider: 'rgba(245, 173, 24, 0.20)',
    dividerStrong: 'rgba(245, 173, 24, 0.42)',
    glow: '0 4px 24px rgba(158, 28, 96, 0.12)',
    activeNav: 'rgba(201, 51, 127, 0.18)',
  },
  light: {
    bg: '#faf6f8',
    paper: '#ffffff',
    rail: '#f5edf1',
    well: '#f6eff3',
    divider: 'rgba(158, 28, 96, 0.14)',
    dividerStrong: 'rgba(158, 28, 96, 0.32)',
    glow: '0 2px 12px rgba(158, 28, 96, 0.06)',
    activeNav: 'rgba(158, 28, 96, 0.10)',
  },
} as const

export function buildTheme(mode: 'light' | 'dark') {
  const isDark = mode === 'dark'
  const surface = isDark ? zrTokens.dark : zrTokens.light
  return createTheme({
    palette: {
      mode,
      primary: isDark
        ? { main: '#c9337f', light: '#e268a4', dark: '#9e1c60', contrastText: '#fff5fa' }
        : { main: '#9e1c60', light: '#c9337f', dark: '#6d1242', contrastText: '#ffffff' },
      secondary: isDark
        ? { main: '#f5ad18', light: '#ffd066', dark: '#c68400', contrastText: '#1a0e15' }
        : { main: '#c68400', light: '#f5ad18', dark: '#8f5e00', contrastText: '#ffffff' },
      success: { main: isDark ? '#66bb6a' : '#2e7d32' },
      info: { main: isDark ? '#38bdf8' : '#0277bd' },
      warning: { main: isDark ? '#f5ad18' : '#ed6c02' },
      error: { main: isDark ? '#ef5350' : '#d32f2f' },
      background: { default: surface.bg, paper: surface.paper },
      text: isDark
        ? { primary: '#fff0f7', secondary: '#d4b2c4', disabled: 'rgba(255, 240, 247, 0.45)' }
        : { primary: '#26111c', secondary: '#6b495a' },
      divider: surface.divider,
    },
    shape: { borderRadius: 10 },
    typography: {
      fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, "Helvetica Neue", Arial, sans-serif',
      h5: { fontWeight: 700, letterSpacing: '-0.015em' },
      h6: { fontWeight: 600, letterSpacing: '-0.01em' },
      overline: { letterSpacing: '0.08em', fontWeight: 600 },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: surface.bg,
            ...(isDark
              ? {
                  backgroundImage: zrTokens.gradients.vignette,
                  backgroundRepeat: 'no-repeat',
                  backgroundAttachment: 'fixed',
                }
              : {}),
            '*::-webkit-scrollbar': {
              width: '10px',
              height: '10px',
            },
            '*::-webkit-scrollbar-track': {
              background: surface.bg,
            },
            '*::-webkit-scrollbar-thumb': {
              background: isDark ? zrTokens.gradients.scrollbar : 'rgba(158, 28, 96, 0.25)',
              borderRadius: '6px',
            },
            '*::-webkit-scrollbar-thumb:hover': {
              background: isDark ? zrTokens.gradients.scrollbarHover : 'rgba(158, 28, 96, 0.45)',
            },
          },
          'code': {
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
            fontSize: '0.88em',
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          outlined: {
            borderColor: surface.divider,
            borderRadius: 12,
            boxShadow: surface.glow,
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: { textTransform: 'none', fontWeight: 600, borderRadius: 8 },
          outlined: { borderColor: surface.dividerStrong },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { fontWeight: 500, borderRadius: 7 },
        },
      },
      MuiTabs: {
        styleOverrides: {
          indicator: {
            backgroundColor: isDark ? '#f5ad18' : '#9e1c60',
            height: 2,
          },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 600,
            minHeight: 48,
            '&.Mui-selected': {
              color: isDark ? '#ffd066' : '#9e1c60',
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 600,
            borderColor: surface.divider,
            '&.Mui-selected': {
              backgroundColor: surface.activeNav,
              borderColor: surface.dividerStrong,
              color: isDark ? '#fff0f7' : '#9e1c60',
              '&:hover': {
                backgroundColor: isDark ? 'rgba(201, 51, 127, 0.28)' : 'rgba(158, 28, 96, 0.16)',
              },
            },
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          notchedOutline: {
            borderColor: surface.divider,
          },
          root: {
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: surface.dividerStrong,
            },
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            border: `1px solid ${surface.dividerStrong}`,
            borderRadius: 12,
            backgroundImage: 'none',
          },
        },
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            backgroundColor: surface.rail,
            backgroundImage: 'none',
            borderRight: `1px solid ${surface.divider}`,
          },
        },
      },
    },
  })
}
