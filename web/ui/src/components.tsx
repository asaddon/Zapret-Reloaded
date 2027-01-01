import { useSyncExternalStore } from 'react'
import { Alert, Box, Card, CardContent, Chip, Snackbar, Stack, Tooltip, Typography } from '@mui/material'
import InfoIcon from '@mui/icons-material/InfoOutlined'

export function Tip({
  title,
  children,
  placement,
}: {
  title: React.ReactNode
  children: React.ReactElement
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'bottom-start' | 'top-start'
}) {
  if (!title) return children
  return (
    <Tooltip arrow enterTouchDelay={0} leaveTouchDelay={4000} placement={placement} title={title}>
      {children}
    </Tooltip>
  )
}

export function HelpTip({ title }: { title: React.ReactNode }) {
  return (
    <Tip title={title}>
      <InfoIcon
        sx={{
          fontSize: 15,
          color: 'text.disabled',
          cursor: 'help',
          verticalAlign: 'middle',
          ml: 0.5,
          '&:hover': { color: 'text.secondary' },
        }}
      />
    </Tip>
  )
}

// ---- tiny global toast ----
type Toast = { id: number; msg: string; sev: 'success' | 'error' | 'info' | 'warning' } | null
let current: Toast = null
const subs = new Set<() => void>()
export function toast(msg: string, sev: 'success' | 'error' | 'info' | 'warning' = 'success') {
  current = { id: Date.now(), msg, sev }
  subs.forEach((f) => f())
}
export function Toaster() {
  const t = useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => current,
  )
  return (
    <Snackbar
      key={t?.id}
      open={!!t}
      autoHideDuration={4000}
      onClose={() => {
        current = null
        subs.forEach((f) => f())
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      {t ? (
        <Alert severity={t.sev} variant="filled" sx={{ width: '100%' }}>
          {t.msg}
        </Alert>
      ) : undefined}
    </Snackbar>
  )
}

export function Section({
  title, subtitle, action, children,
}: { title: string; subtitle?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card variant="outlined">
      <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack direction="row" sx={{ alignItems: 'flex-start', mb: 2, gap: 2 }}>
          <Box sx={{ flex: 1 }}>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>{title}</Typography>
            {subtitle && (
              <Typography variant="body2" color="text.secondary">
                {subtitle}
              </Typography>
            )}
          </Box>
          {action}
        </Stack>
        {children}
      </CardContent>
    </Card>
  )
}

export function Mono({ children, wrap = true }: { children: React.ReactNode; wrap?: boolean }) {
  return (
    <Box
      component="code"
      sx={(theme) => ({
        display: 'block',
        fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
        fontSize: 13,
        p: 1.5,
        borderRadius: 1.5,
        border: 1,
        borderColor: 'divider',
        bgcolor: theme.palette.mode === 'dark' ? 'rgba(0, 0, 0, 0.36)' : 'rgba(0, 0, 0, 0.035)',
        whiteSpace: wrap ? 'pre-wrap' : 'pre',
        wordBreak: 'break-all',
        overflowX: 'auto',
      })}
    >
      {children}
    </Box>
  )
}

export function LogBox({ lines, height = 320 }: { lines: string[]; height?: number }) {
  return (
    <Box
      sx={(theme) => ({
        fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
        fontSize: 12,
        p: 1.5,
        borderRadius: 1.5,
        border: 1,
        borderColor: 'divider',
        bgcolor: theme.palette.mode === 'dark' ? 'rgba(0, 0, 0, 0.36)' : 'rgba(0, 0, 0, 0.035)',
        height,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
      })}
      ref={(el: HTMLDivElement | null) => {
        if (el) el.scrollTop = el.scrollHeight
      }}
    >
      {lines.length ? lines.join('\n') : 'No entries.'}
    </Box>
  )
}

export function StateChip({ on, onLabel = 'Running', offLabel = 'Stopped' }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return (
    <Chip
      size="small"
      color={on ? 'success' : 'default'}
      variant={on ? 'outlined' : 'outlined'}
      label={
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
          <Box
            sx={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              bgcolor: on ? 'success.main' : 'text.disabled',
            }}
          />
          <span>{on ? onLabel : offLabel}</span>
        </Stack>
      }
    />
  )
}
