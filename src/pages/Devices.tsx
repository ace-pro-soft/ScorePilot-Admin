import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Box, Button, Chip, Grid, InputAdornment, Link, MenuItem, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TablePagination, TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import SearchIcon from '@mui/icons-material/Search'
import { get } from '../api'
import { useAuth } from '../auth'
import { EmptyRow, ErrorBox, Kpi, Loading, PageHeader, ago, useLoad, when } from '../components/common'
import { devicePlatforms, fromDateInput, type Target } from '../components/targeting'
import { MessageDialog } from './Messages'

type DeviceRow = {
  id: number; device_id: string; user_id: number | null; email: string; platform: string; update_platform: string
  app_version: string; app_version_code: number; device_name: string; os_name: string; os_version: string; last_ip: string
  install_source: string; install_version: string; installed_at: string | null; first_seen_at: string; last_seen_at: string
  online: boolean
}
type Summary = {
  online: number; active_24h: number; active_7d: number; active_30d: number; total: number
  by_platform: { platform: string; online: number; total: number }[] | null
}
type DevicesResponse = { devices: DeviceRow[]; total: number; summary: Summary; online_window_seconds: number }

const statuses = [
  { id: 'online', label: 'Online now' }, { id: '24h', label: 'Active in 24 hours' }, { id: '7d', label: 'Active in 7 days' },
  { id: '30d', label: 'Active in 30 days' }, { id: 'all', label: 'All devices' },
]

/** App installations: who is online now and lately, by platform, version and install date. */
export default function Devices() {
  const { can } = useAuth()
  const [status, setStatus] = useState('online')
  const [platform, setPlatform] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [seenFrom, setSeenFrom] = useState('')
  const [seenTo, setSeenTo] = useState('')
  const [instFrom, setInstFrom] = useState('')
  const [instTo, setInstTo] = useState('')
  const [page, setPage] = useState(0)
  const [messaging, setMessaging] = useState(false)
  const params = new URLSearchParams({ status, page: String(page + 1), per_page: '50' })
  if (platform) params.set('platform', platform)
  if (search) params.set('q', search)
  const dates: [string, string][] = [['first_seen_from', seenFrom], ['first_seen_to', seenTo], ['installed_from', instFrom], ['installed_to', instTo]]
  for (const [k, v] of dates) if (v) params.set(k, fromDateInput(v)!)
  const query = params.toString()
  const { data, error, loading, reload } = useLoad(() => get<DevicesResponse>(`/devices?${query}`), [query])

  // Online status changes by the minute: refresh while watching.
  useEffect(() => {
    const t = setInterval(() => reload(), 30_000)
    return () => clearInterval(t)
  }, [reload])

  const s = data?.summary
  const filterTarget: Partial<Target> = {
    online: status === 'online', active_days: { '24h': 1, '7d': 7, '30d': 30 }[status] ?? 0,
    platforms: platform ? [platform] : [],
    first_seen_from: fromDateInput(seenFrom), first_seen_to: fromDateInput(seenTo),
    installed_from: fromDateInput(instFrom), installed_to: fromDateInput(instTo),
  }
  const resetPage = <T,>(fn: (v: T) => void) => (v: T) => { setPage(0); fn(v) }

  return (
    <>
      <PageHeader title="Devices"
        subtitle={`Online: reported in the last ${Math.round((data?.online_window_seconds ?? 120) / 60)} minutes (the apps report every minute while open)`}
        actions={can('content.write') && <Button variant="contained" onClick={() => setMessaging(true)}>Message these devices</Button>} />
      {s && (
        <Grid container spacing={2} sx={{ mb: 2 }}>
          <Grid item xs={6} md={2.4}><Kpi label="Online now" value={s.online} tone={s.online ? 'good' : undefined} /></Grid>
          <Grid item xs={6} md={2.4}><Kpi label="Active in 24 hours" value={s.active_24h} /></Grid>
          <Grid item xs={6} md={2.4}><Kpi label="Active in 7 days" value={s.active_7d} /></Grid>
          <Grid item xs={6} md={2.4}><Kpi label="Active in 30 days" value={s.active_30d} /></Grid>
          <Grid item xs={12} md={2.4}><Kpi label="All devices" value={s.total} /></Grid>
        </Grid>
      )}
      {s?.by_platform && s.by_platform.length > 0 && (
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 2 }}>
          {s.by_platform.map((p) => (
            <Chip key={p.platform} variant="outlined" label={`${p.platform}: ${p.online} online / ${p.total}`}
              onClick={devicePlatforms.some((x) => x.id === p.platform) ? () => { setPage(0); setPlatform(p.platform) } : undefined} />
          ))}
        </Stack>
      )}
      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} useFlexGap flexWrap="wrap">
          <TextField select size="small" label="Status" value={status} onChange={(e) => resetPage(setStatus)(e.target.value)} sx={{ minWidth: 190 }}>
            {statuses.map((x) => <MenuItem key={x.id} value={x.id}>{x.label}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="Platform" value={platform} onChange={(e) => resetPage(setPlatform)(e.target.value)} sx={{ minWidth: 150 }}
            SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
            <MenuItem value="">All</MenuItem>
            {devicePlatforms.map((p) => <MenuItem key={p.id} value={p.id}>{p.label}</MenuItem>)}
          </TextField>
          <TextField size="small" placeholder="Device, device id or email" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setPage(0); setSearch(q.trim()) } }} sx={{ minWidth: 260 }}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
        </Stack>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} useFlexGap flexWrap="wrap" sx={{ mt: 2 }}>
          <TextField type="date" size="small" label="First seen on or after" value={seenFrom} InputLabelProps={{ shrink: true }} onChange={(e) => resetPage(setSeenFrom)(e.target.value)} />
          <TextField type="date" size="small" label="First seen before" value={seenTo} InputLabelProps={{ shrink: true }} onChange={(e) => resetPage(setSeenTo)(e.target.value)} />
          <TextField type="date" size="small" label="Installed on or after" value={instFrom} InputLabelProps={{ shrink: true }} onChange={(e) => resetPage(setInstFrom)(e.target.value)} />
          <TextField type="date" size="small" label="Installed before" value={instTo} InputLabelProps={{ shrink: true }} onChange={(e) => resetPage(setInstTo)(e.target.value)} />
          {(seenFrom || seenTo || instFrom || instTo) && (
            <Button size="small" onClick={() => { setPage(0); setSeenFrom(''); setSeenTo(''); setInstFrom(''); setInstTo('') }}>Clear dates</Button>
          )}
        </Stack>
      </Paper>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data ? <Loading /> : (
        <Paper>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Device</TableCell><TableCell>App</TableCell><TableCell>Account</TableCell>
                  <TableCell>First seen</TableCell><TableCell>Installed</TableCell><TableCell>Last seen</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data?.devices.length === 0 && <EmptyRow cols={6} text="No devices match." />}
                {data?.devices.map((d) => (
                  <TableRow key={d.id} hover>
                    <TableCell>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <Box sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, bgcolor: d.online ? 'success.main' : 'grey.500' }} title={d.online ? 'online' : 'offline'} />
                        <Box>
                          <Typography variant="body2" fontWeight={600}>{d.device_name || d.os_name || d.platform || 'device'}</Typography>
                          <Tooltip title={`Device id ${d.device_id}${d.last_ip ? ` · IP ${d.last_ip}` : ''}`}>
                            <Typography variant="caption" color="text.secondary">{[d.platform, d.os_name, d.os_version].filter(Boolean).join(' · ')}</Typography>
                          </Tooltip>
                        </Box>
                      </Stack>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2">{d.app_version || '–'}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {d.app_version_code ? `code ${d.app_version_code}` : ''}{d.update_platform ? ` · ${d.update_platform}` : ''}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      {d.user_id
                        ? <Link component={RouterLink} to={`/users/${d.user_id}`}>{d.email}</Link>
                        : <Typography variant="body2" color="text.secondary">guest</Typography>}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{when(d.first_seen_at)}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Typography variant="body2">{d.installed_at ? when(d.installed_at) : '–'}</Typography>
                      {(d.install_version || d.install_source) && (
                        <Typography variant="caption" color="text.secondary">{[d.install_version, d.install_source].filter(Boolean).join(' · ')}</Typography>
                      )}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Tooltip title={when(d.last_seen_at)}><span>{d.online ? 'online' : ago(d.last_seen_at)}</span></Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination component="div" count={data?.total ?? 0} page={page} rowsPerPage={50} rowsPerPageOptions={[50]} onPageChange={(_, p) => setPage(p)} />
        </Paper>
      )}
      <MessageDialog open={messaging} onClose={() => setMessaging(false)} initial={filterTarget} />
    </>
  )
}
