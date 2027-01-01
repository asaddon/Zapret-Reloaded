import { createTheme } from '@mui/material'

export type ThemePresetId = 'emerald' | 'indigo' | 'signal' | 'teal'

export interface ThemePresetMeta {
  id: ThemePresetId
  name: string
  subtitle: string
  swatch: [string, string]
}

export const THEME_PRESETS: ThemePresetMeta[] = [
  { id: 'emerald', name: 'Obsidian & Emerald', subtitle: 'Crisp security slate (default)', swatch: ['#10b981', '#22d3ee'] },
  { id: 'indigo', name: 'Midnight & Indigo', subtitle: 'Calm navy & sky blue', swatch: ['#818cf8', '#38bdf8'] },
  { id: 'signal', name: 'Graphite & Signal', subtitle: 'Bold router hardware orange', swatch: ['#fb923c', '#60a5fa'] },
  { id: 'teal', name: 'Zinc & Teal', subtitle: 'Minimal high-contrast zinc', swatch: ['#2dd4bf', '#a78bfa'] },
]

export function isThemePreset(v: string | null): v is ThemePresetId {
  return v === 'emerald' || v === 'indigo' || v === 'signal' || v === 'teal'
}

interface SurfaceTokens {
  bg: string
  paper: string
  rail: string
  well: string
  appBar: string
  divider: string
  dividerStrong: string
  glow: string
  activeNav: string
  activeNavHover: string
  logoShadow: string
  logoIconColor: string
}

interface ThemeTokenSet {
  gradients: {
    logo: string
    scrollbar: string
    scrollbarHover: string
    vignette: string
  }
  primaryDark: { main: string; light: string; dark: string; contrastText: string }
  primaryLight: { main: string; light: string; dark: string; contrastText: string }
  secondaryDark: { main: string; light: string; dark: string; contrastText: string }
  secondaryLight: { main: string; light: string; dark: string; contrastText: string }
  textDark: { primary: string; secondary: string; disabled: string }
  textLight: { primary: string; secondary: string }
  dark: SurfaceTokens
  light: SurfaceTokens
}

const TOKEN_SETS: Record<ThemePresetId, ThemeTokenSet> = {
  emerald: {
    gradients: {
      logo: 'linear-gradient(135deg, #10b981 0%, #22d3ee 100%)',
      scrollbar: 'linear-gradient(180deg, #10b981 0%, #0f766e 100%)',
      scrollbarHover: 'linear-gradient(180deg, #34d399 0%, #22d3ee 100%)',
      vignette: 'radial-gradient(ellipse 80% 42% at 50% -10%, rgba(16, 185, 129, 0.16), transparent 70%)',
    },
    primaryDark: { main: '#10b981', light: '#34d399', dark: '#059669', contrastText: '#04130e' },
    primaryLight: { main: '#059669', light: '#10b981', dark: '#047857', contrastText: '#ffffff' },
    secondaryDark: { main: '#22d3ee', light: '#67e8f9', dark: '#0891b2', contrastText: '#061418' },
    secondaryLight: { main: '#0891b2', light: '#22d3ee', dark: '#0e7490', contrastText: '#ffffff' },
    textDark: { primary: '#f1f5f9', secondary: '#94a3b8', disabled: 'rgba(241, 245, 249, 0.42)' },
    textLight: { primary: '#0f172a', secondary: '#475569' },
    dark: {
      bg: '#0b0f14',
      paper: '#111821',
      rail: '#080c10',
      well: '#070b0f',
      appBar: 'rgba(11, 15, 20, 0.85)',
      divider: 'rgba(148, 163, 184, 0.16)',
      dividerStrong: 'rgba(16, 185, 129, 0.40)',
      glow: '0 4px 24px rgba(0, 0, 0, 0.28)',
      activeNav: 'rgba(16, 185, 129, 0.14)',
      activeNavHover: 'rgba(16, 185, 129, 0.22)',
      logoShadow: '0 0 18px rgba(16, 185, 129, 0.30)',
      logoIconColor: '#04130e',
    },
    light: {
      bg: '#f4f7f6',
      paper: '#ffffff',
      rail: '#ecf2f0',
      well: '#eff4f2',
      appBar: 'rgba(244, 247, 246, 0.88)',
      divider: 'rgba(15, 23, 42, 0.12)',
      dividerStrong: 'rgba(5, 150, 105, 0.36)',
      glow: '0 2px 10px rgba(15, 23, 42, 0.05)',
      activeNav: 'rgba(5, 150, 105, 0.10)',
      activeNavHover: 'rgba(5, 150, 105, 0.16)',
      logoShadow: '0 2px 10px rgba(5, 150, 105, 0.20)',
      logoIconColor: '#ffffff',
    },
  },
  indigo: {
    gradients: {
      logo: 'linear-gradient(135deg, #6366f1 0%, #38bdf8 100%)',
      scrollbar: 'linear-gradient(180deg, #818cf8 0%, #4338ca 100%)',
      scrollbarHover: 'linear-gradient(180deg, #a5b4fc 0%, #38bdf8 100%)',
      vignette: 'radial-gradient(ellipse 80% 42% at 50% -10%, rgba(99, 102, 241, 0.18), transparent 70%)',
    },
    primaryDark: { main: '#818cf8', light: '#a5b4fc', dark: '#4f46e5', contrastText: '#0c0f1d' },
    primaryLight: { main: '#4f46e5', light: '#818cf8', dark: '#3730a3', contrastText: '#ffffff' },
    secondaryDark: { main: '#38bdf8', light: '#7dd3fc', dark: '#0284c7', contrastText: '#061520' },
    secondaryLight: { main: '#0284c7', light: '#38bdf8', dark: '#0369a1', contrastText: '#ffffff' },
    textDark: { primary: '#eef2ff', secondary: '#9aa5ce', disabled: 'rgba(238, 242, 255, 0.42)' },
    textLight: { primary: '#111827', secondary: '#4b5563' },
    dark: {
      bg: '#0b0e18',
      paper: '#121728',
      rail: '#080a12',
      well: '#070a11',
      appBar: 'rgba(11, 14, 24, 0.85)',
      divider: 'rgba(148, 163, 184, 0.16)',
      dividerStrong: 'rgba(129, 140, 248, 0.42)',
      glow: '0 4px 24px rgba(0, 0, 0, 0.30)',
      activeNav: 'rgba(129, 140, 248, 0.16)',
      activeNavHover: 'rgba(129, 140, 248, 0.24)',
      logoShadow: '0 0 18px rgba(99, 102, 241, 0.34)',
      logoIconColor: '#ffffff',
    },
    light: {
      bg: '#f5f6fb',
      paper: '#ffffff',
      rail: '#eceff9',
      well: '#f0f2fa',
      appBar: 'rgba(245, 246, 251, 0.88)',
      divider: 'rgba(17, 24, 39, 0.12)',
      dividerStrong: 'rgba(79, 70, 229, 0.34)',
      glow: '0 2px 10px rgba(17, 24, 39, 0.05)',
      activeNav: 'rgba(79, 70, 229, 0.10)',
      activeNavHover: 'rgba(79, 70, 229, 0.16)',
      logoShadow: '0 2px 10px rgba(79, 70, 229, 0.22)',
      logoIconColor: '#ffffff',
    },
  },
  signal: {
    gradients: {
      logo: 'linear-gradient(135deg, #f97316 0%, #60a5fa 100%)',
      scrollbar: 'linear-gradient(180deg, #fb923c 0%, #c2410c 100%)',
      scrollbarHover: 'linear-gradient(180deg, #fdba74 0%, #60a5fa 100%)',
      vignette: 'radial-gradient(ellipse 80% 42% at 50% -10%, rgba(249, 115, 22, 0.14), transparent 70%)',
    },
    primaryDark: { main: '#fb923c', light: '#fdba74', dark: '#ea580c', contrastText: '#1a0d04' },
    primaryLight: { main: '#ea580c', light: '#fb923c', dark: '#c2410c', contrastText: '#ffffff' },
    secondaryDark: { main: '#60a5fa', light: '#93c5fd', dark: '#2563eb', contrastText: '#081224' },
    secondaryLight: { main: '#2563eb', light: '#60a5fa', dark: '#1d4ed8', contrastText: '#ffffff' },
    textDark: { primary: '#f4f4f5', secondary: '#a1a1aa', disabled: 'rgba(244, 244, 245, 0.42)' },
    textLight: { primary: '#18181b', secondary: '#52525b' },
    dark: {
      bg: '#101114',
      paper: '#17191e',
      rail: '#0c0d10',
      well: '#0a0b0e',
      appBar: 'rgba(16, 17, 20, 0.85)',
      divider: 'rgba(161, 161, 170, 0.16)',
      dividerStrong: 'rgba(251, 146, 60, 0.42)',
      glow: '0 4px 24px rgba(0, 0, 0, 0.30)',
      activeNav: 'rgba(251, 146, 60, 0.15)',
      activeNavHover: 'rgba(251, 146, 60, 0.24)',
      logoShadow: '0 0 18px rgba(249, 115, 22, 0.28)',
      logoIconColor: '#1a0d04',
    },
    light: {
      bg: '#f7f6f4',
      paper: '#ffffff',
      rail: '#f0eeeb',
      well: '#f2f0ed',
      appBar: 'rgba(247, 246, 244, 0.88)',
      divider: 'rgba(24, 24, 27, 0.12)',
      dividerStrong: 'rgba(234, 88, 12, 0.34)',
      glow: '0 2px 10px rgba(24, 24, 27, 0.05)',
      activeNav: 'rgba(234, 88, 12, 0.10)',
      activeNavHover: 'rgba(234, 88, 12, 0.16)',
      logoShadow: '0 2px 10px rgba(234, 88, 12, 0.22)',
      logoIconColor: '#ffffff',
    },
  },
  teal: {
    gradients: {
      logo: 'linear-gradient(135deg, #2dd4bf 0%, #a78bfa 100%)',
      scrollbar: 'linear-gradient(180deg, #2dd4bf 0%, #0f766e 100%)',
      scrollbarHover: 'linear-gradient(180deg, #5eead4 0%, #a78bfa 100%)',
      vignette: 'radial-gradient(ellipse 80% 42% at 50% -10%, rgba(45, 212, 191, 0.14), transparent 70%)',
    },
    primaryDark: { main: '#2dd4bf', light: '#5eead4', dark: '#0d9488', contrastText: '#041412' },
    primaryLight: { main: '#0d9488', light: '#14b8a6', dark: '#0f766e', contrastText: '#ffffff' },
    secondaryDark: { main: '#a78bfa', light: '#c4b5fd', dark: '#7c3aed', contrastText: '#140c24' },
    secondaryLight: { main: '#7c3aed', light: '#a78bfa', dark: '#6d28d9', contrastText: '#ffffff' },
    textDark: { primary: '#fafafa', secondary: '#a1a1aa', disabled: 'rgba(250, 250, 250, 0.42)' },
    textLight: { primary: '#09090b', secondary: '#52525b' },
    dark: {
      bg: '#09090b',
      paper: '#121216',
      rail: '#060608',
      well: '#050507',
      appBar: 'rgba(9, 9, 11, 0.85)',
      divider: 'rgba(161, 161, 170, 0.16)',
      dividerStrong: 'rgba(45, 212, 191, 0.40)',
      glow: '0 4px 24px rgba(0, 0, 0, 0.34)',
      activeNav: 'rgba(45, 212, 191, 0.14)',
      activeNavHover: 'rgba(45, 212, 191, 0.22)',
      logoShadow: '0 0 18px rgba(45, 212, 191, 0.28)',
      logoIconColor: '#041412',
    },
    light: {
      bg: '#f5f6f7',
      paper: '#ffffff',
      rail: '#eceef0',
      well: '#eff1f3',
      appBar: 'rgba(245, 246, 247, 0.88)',
      divider: 'rgba(9, 9, 11, 0.12)',
      dividerStrong: 'rgba(13, 148, 136, 0.36)',
      glow: '0 2px 10px rgba(9, 9, 11, 0.05)',
      activeNav: 'rgba(13, 148, 136, 0.10)',
      activeNavHover: 'rgba(13, 148, 136, 0.16)',
      logoShadow: '0 2px 10px rgba(13, 148, 136, 0.20)',
      logoIconColor: '#ffffff',
    },
  },
}

export function getThemeTokens(preset: ThemePresetId): ThemeTokenSet {
  return TOKEN_SETS[preset] || TOKEN_SETS.emerald
}

export function buildTheme(mode: 'light' | 'dark', preset: ThemePresetId = 'emerald') {
  const isDark = mode === 'dark'
  const tokens = getThemeTokens(preset)
  const surface = isDark ? tokens.dark : tokens.light
  const primary = isDark ? tokens.primaryDark : tokens.primaryLight
  const secondary = isDark ? tokens.secondaryDark : tokens.secondaryLight
  const text = isDark ? tokens.textDark : tokens.textLight

  return createTheme({
    palette: {
      mode,
      primary,
      secondary,
      success: { main: isDark ? '#4ade80' : '#16a34a' },
      info: { main: isDark ? '#38bdf8' : '#0284c7' },
      warning: { main: isDark ? '#fbbf24' : '#d97706' },
      error: { main: isDark ? '#f87171' : '#dc2626' },
      background: { default: surface.bg, paper: surface.paper },
      text,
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
                  backgroundImage: tokens.gradients.vignette,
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
              background: isDark ? tokens.gradients.scrollbar : 'rgba(100, 116, 139, 0.28)',
              borderRadius: '6px',
            },
            '*::-webkit-scrollbar-thumb:hover': {
              background: isDark ? tokens.gradients.scrollbarHover : 'rgba(100, 116, 139, 0.45)',
            },
          },
          code: {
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
            backgroundColor: primary.main,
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
              color: isDark ? primary.light : primary.main,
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
              color: isDark ? primary.light : primary.main,
              '&:hover': {
                backgroundColor: surface.activeNavHover,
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
