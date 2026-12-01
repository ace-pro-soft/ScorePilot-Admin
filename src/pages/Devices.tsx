import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, InputAdornment, LinearProgress,
  Link, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField,
  Tooltip, Typography,
} from '@mui/material'
import SearchIcon from '@mui/icons-material/Search'
import { ApiError, get, post } from '../api'
import { useAuth } from '../auth'
import { EmptyRow, ErrorBox, Loading, PageHeader, ago, useLoad, useToast, when } from '../components/common'
import { devicePlatforms, fromDateInput, type Target } from '../components/targeting'
import { MessageDialog } from './Messages'

type DeviceRow = {
  id: number; device_id: string; user_id: number | null; email: string; platform: string; update_platform: string
  app_version: string; app_version_code: number; device_name: string; os_name: string; os_version: string; last_ip: string
  install_source: string; install_version: string; installed_at: string | null; first_seen_at: string; last_seen_at: string
  online: boolean
  /** The version chosen for the device to update to (0: none), and how far it has got. */
  target_release_id: number; target_version: string; target_code: number; target_platform: string; target_status: string
  target_set_at: string | null; target_set_by: string
  update_state: string; update_progress: number; update_error: string; update_state_at: string | null; notified_at: string | null
}
type Summary = {
  online: number; active_24h: number; active_7d: number; active_30d: number; total: number
  by_platform: { platform: string; online: number; total: number }[] | null
}
type VersionCount = { version: string; devices: number }
type DevicesResponse = { devices: DeviceRow[]; total: number; summary: Summary; versions: VersionCount[]; online_window_seconds: number }
type Release = { id: number; platform: string; version_code: number; version_name: string; status: string; required: boolean }
type TargetResult = { devices: number; set: number; notified: number; other_platform: number; up_to_date: number }
/** Who a version is set for: the ticked devices, or every device the filters match. */
type Selection = { device_ids: number[] } | { all: true; filter: Record<string, string> }

const statuses = [
  { id: 'all', label: 'All devices' }, { id: 'online', label: 'Online now' }, { id: '24h', label: 'Active 24 h' },
  { id: '7d', label: 'Active 7 days' }, { id: '30d', label: 'Active 30 days' },
]

const platformNames: Record<string, string> = {
  android: 'Android', 'win-x64': 'Windows', 'linux-x64': 'Linux', 'osx-arm64': 'macOS (Apple silicon)', 'osx-x64': 'macOS (Intel)',
}

/** The release platform a device updates from (as the server works it out). '' for a Mac that hasn't checked yet. */
function updatePlatformOf(d: DeviceRow) {
  if (d.update_platform) return d.update_platform
  const p = d.platform.toLowerCase()
  if (p === 'android') return 'android'
  if (['windows', 'win-x64', 'win', 'win32'].includes(p)) return 'win-x64'
  if (['linux', 'linux-x64'].includes(p)) return 'linux-x64'
  if (p === 'osx-arm64' || p === 'osx-x64') return p
  return ''
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** App installations with their installed version and the version each is set to update to. */
export default function Devices() {
  const { can } = useAuth()
  const writable = can('ops.write')
  const [status, setStatus] = useState('all')
  const [platform, setPlatform] = useState('')
  const [version, setVersion] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [instFrom, setInstFrom] = useState('')
  const [instTo, setInstTo] = useState('')
  const [page, setPage] = useState(0)
  const [messaging, setMessaging] = useState(false)
  // Ticked devices (kept across pages), or every device the filters match.
  const [picked, setPicked] = useState<Map<number, DeviceRow>>(new Map())
  const [allMatching, setAllMatching] = useState(false)
  const [setting, setSetting] = useState<{ selection: Selection; count: number; platforms: Set<string> | null } | null>(null)

  const filter: Record<string, string> = { status }
  if (platform) filter.platform = platform
  if (version) filter.version = version
  if (search) filter.q = search
  if (instFrom) filter.installed_from = fromDateInput(instFrom)!
  if (instTo) filter.installed_to = fromDateInput(instTo)!
  const query = new URLSearchParams({ ...filter, page: String(page + 1), per_page: '50' }).toString()
  const { data, error, loading, reload } = useLoad(() => get<DevicesResponse>(`/devices?${query}`), [query])

  // Online status and update progress change by the minute: refresh while watching.
  useEffect(() => {
    const t = setInterval(() => reload(), 30_000)
    return () => clearInterval(t)
  }, [reload])

  const clearPicks = () => { setPicked(new Map()); setAllMatching(false) }
  // A filter change starts from the first page and an empty selection.
  const onFilter = <T,>(fn: (v: T) => void) => (v: T) => { setPage(0); clearPicks(); fn(v) }

  const s = data?.summary
  const rows = data?.devices ?? []
  const total = data?.total ?? 0
  const pageAll = rows.length > 0 && rows.every((d) => picked.has(d.id))
  const pageSome = rows.some((d) => picked.has(d.id))
  const count = allMatching ? total : picked.size
  const togglePage = () => {
    setAllMatching(false)
    setPicked((prev) => {
      const next = new Map(prev)
      for (const d of rows) if (pageAll) next.delete(d.id); else next.set(d.id, d)
      return next
    })
  }
  const toggle = (d: DeviceRow) => {
    setAllMatching(false)
    setPicked((prev) => {
      const next = new Map(prev)
      if (next.has(d.id)) next.delete(d.id); else next.set(d.id, d)
      return next
    })
  }
  const setFor = (selection: Selection, n: number, devs: DeviceRow[] | null) =>
    setSetting({ selection, count: n, platforms: devs ? new Set(devs.map(updatePlatformOf)) : null })
  const setPicked_ = () => allMatching
    ? setFor({ all: true, filter }, total, null)
    : setFor({ device_ids: [...picked.keys()] }, picked.size, [...picked.values()])

  const filterTarget: Partial<Target> = {
    online: status === 'online', active_days: { '24h': 1, '7d': 7, '30d': 30 }[status] ?? 0,
    platforms: platform ? [platform] : [],
    installed_from: fromDateInput(instFrom), installed_to: fromDateInput(instTo),
  }

  return (
    <>
      <PageHeader title="Devices"
        subtitle="Every app installation and the version it runs. Tick devices and choose the version they update to."
        actions={can('content.write') && <Button variant="outlined" onClick={() => setMessaging(true)}>Message these devices</Button>} />
      {s && (
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 2 }}>
          {([
            ['All devices', s.total, ''],
            ['Online now', s.online, `Reported in the last ${Math.round((data?.online_window_seconds ?? 120) / 60)} minutes (the apps report every minute while open)`],
            ['Active 24 h', s.active_24h, 'Reported in the last 24 hours'],
            ['Active 7 days', s.active_7d, 'Reported in the last 7 days'],
            ['Active 30 days', s.active_30d, 'Reported in the last 30 days'],
          ] as [string, number, string][]).map(([label, n, tip]) => (
            <Tooltip key={label} title={tip}>
              <Paper variant="outlined" sx={{ px: 1.5, py: 0.75, display: 'flex', alignItems: 'baseline', gap: 1 }}>
                <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>{label}</Typography>
                <Typography variant="h6" component="span" sx={{ lineHeight: 1.2, color: label === 'Online now' && n > 0 ? 'success.main' : 'text.primary' }}>
                  {n}
                </Typography>
              </Paper>
            </Tooltip>
          ))}
        </Stack>
      )}
      <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
        <Stack direction="row" spacing={1.5} useFlexGap flexWrap="wrap" alignItems="center">
          <TextField select size="small" label="Status" value={status} onChange={(e) => onFilter(setStatus)(e.target.value)} sx={{ width: 145 }}>
            {statuses.map((x) => <MenuItem key={x.id} value={x.id}>{x.label}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="Platform" value={platform} sx={{ width: 125 }}
            onChange={(e) => { onFilter(setPlatform)(e.target.value); setVersion('') }}
            SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
            <MenuItem value="">All</MenuItem>
            {devicePlatforms.map((p) => (
              <MenuItem key={p.id} value={p.id}>
                {p.label}{s?.by_platform?.find((x) => x.platform === p.id) ? ` (${s.by_platform.find((x) => x.platform === p.id)!.total})` : ''}
              </MenuItem>
            ))}
          </TextField>
          <TextField select size="small" label="Installed version" value={version} onChange={(e) => onFilter(setVersion)(e.target.value)} sx={{ width: 140 }}
            SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
            <MenuItem value="">Any</MenuItem>
            {version && !data?.versions?.some((v) => v.version === version) && <MenuItem value={version}>{version}</MenuItem>}
            {(data?.versions ?? []).map((v) => <MenuItem key={v.version} value={v.version}>{v.version} ({v.devices})</MenuItem>)}
          </TextField>
          <TextField size="small" placeholder="Device, id or email" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') onFilter(setSearch)(q.trim()) }} sx={{ flex: '1 1 160px', minWidth: 160 }}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }} />
          <TextField type="date" size="small" label="Installed on or after" value={instFrom} InputLabelProps={{ shrink: true }} sx={{ width: 152 }}
            onChange={(e) => onFilter(setInstFrom)(e.target.value)} />
          <TextField type="date" size="small" label="Installed before" value={instTo} InputLabelProps={{ shrink: true }} sx={{ width: 152 }}
            onChange={(e) => onFilter(setInstTo)(e.target.value)} />
          {(instFrom || instTo) && (
            <Button size="small" onClick={() => { setPage(0); clearPicks(); setInstFrom(''); setInstTo('') }}>Clear dates</Button>
          )}
        </Stack>
      </Paper>
      {count > 0 && (
        <Alert severity="info" icon={false} sx={{ mb: 2, alignItems: 'center' }}
          action={
            <Stack direction="row" spacing={1}>
              {writable && <Button variant="contained" size="small" onClick={setPicked_}>Set will-update version</Button>}
              <Button size="small" onClick={clearPicks}>Clear</Button>
            </Stack>
          }>
          {allMatching
            ? <><b>All {plural(total, 'matching device')}</b> are selected.</>
            : <>
                <b>{plural(picked.size, 'device')}</b> selected.
                {pageAll && total > rows.length && (
                  <> <Link component="button" variant="body2" onClick={() => setAllMatching(true)} sx={{ verticalAlign: 'baseline' }}>
                    Select all {total} matching devices
                  </Link></>
                )}
              </>}
        </Alert>
      )}
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data ? <Loading /> : (
        <Paper>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox">
                    <Checkbox size="small" checked={allMatching || pageAll} indeterminate={!allMatching && !pageAll && pageSome}
                      disabled={rows.length === 0} onChange={togglePage} inputProps={{ 'aria-label': 'Select the devices on this page' }} />
                  </TableCell>
                  <TableCell>Device</TableCell><TableCell>Installed version</TableCell><TableCell>Will update to</TableCell>
                  <TableCell>Account</TableCell><TableCell>Installed</TableCell><TableCell>Last seen</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.length === 0 && <EmptyRow cols={7} text="No devices match." />}
                {rows.map((d) => (
                  <TableRow key={d.id} hover selected={allMatching || picked.has(d.id)}>
                    <TableCell padding="checkbox">
                      <Checkbox size="small" checked={allMatching || picked.has(d.id)} disabled={allMatching} onChange={() => toggle(d)}
                        inputProps={{ 'aria-label': `Select ${d.device_name || d.device_id}` }} />
                    </TableCell>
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
                      <Typography variant="body2" fontWeight={600}>{d.app_version || '–'}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {d.app_version_code ? `code ${d.app_version_code}` : ''}{d.update_platform ? ` · ${d.update_platform}` : ''}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ minWidth: 170 }}>
                      <TargetCell d={d} onSet={writable ? () => setFor({ device_ids: [d.id] }, 1, [d]) : undefined} />
                    </TableCell>
                    <TableCell>
                      {d.user_id
                        ? <Link component={RouterLink} to={`/users/${d.user_id}`}>{d.email}</Link>
                        : <Typography variant="body2" color="text.secondary">guest</Typography>}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      <Tooltip title={`First seen ${when(d.first_seen_at)}`}>
                        <Typography variant="body2">{when(d.installed_at ?? d.first_seen_at)}</Typography>
                      </Tooltip>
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
          <TablePagination component="div" count={total} page={page} rowsPerPage={50} rowsPerPageOptions={[50]} onPageChange={(_, p) => setPage(p)} />
        </Paper>
      )}
      <TargetDialog value={setting} onClose={() => setSetting(null)} onDone={() => { clearPicks(); reload() }} />
      <MessageDialog open={messaging} onClose={() => setMessaging(false)} initial={filterTarget} />
    </>
  )
}

const stateLook: Record<string, { label: string; color: 'default' | 'info' | 'warning' | 'success' | 'error' }> = {
  offered: { label: 'offered', color: 'info' }, notified: { label: 'notice shown', color: 'info' },
  opened: { label: 'opened', color: 'info' }, later: { label: 'put off', color: 'default' },
  downloading: { label: 'downloading', color: 'warning' }, downloaded: { label: 'downloaded', color: 'warning' },
  installing: { label: 'installing', color: 'warning' }, failed: { label: 'failed', color: 'error' },
  installed: { label: 'installed', color: 'success' },
}

/** The version a device will update to, and how far it has got. */
function TargetCell({ d, onSet }: { d: DeviceRow; onSet?: () => void }) {
  if (!d.target_release_id) {
    return onSet
      ? <Button size="small" onClick={onSet} sx={{ ml: -1 }}>Set</Button>
      : <Typography variant="body2" color="text.secondary">–</Typography>
  }
  const done = d.update_state === 'installed' || (d.app_version_code > 0 && d.app_version_code >= d.target_code)
  const look = done
    ? stateLook.installed
    : d.target_status !== 'published'
      ? { label: 'not offered', color: 'default' as const }
      : stateLook[d.update_state] ?? { label: d.notified_at ? 'notice sent' : 'waiting', color: 'default' as const }
  const why = done
    ? 'The device runs this version or newer.'
    : d.target_status !== 'published'
      ? `This release is ${d.target_status}: the device is offered nothing until it is published again or another version is chosen.`
      : d.update_state === 'failed' && d.update_error
        ? `The last attempt failed: ${d.update_error}`
        : `Set ${when(d.target_set_at)}${d.target_set_by ? ` by ${d.target_set_by}` : ''}. The app gets an update notice when it is open and is offered the update at its next check.`
  return (
    <Box>
      <Stack direction="row" spacing={0.75} alignItems="center">
        <Tooltip title={onSet ? 'Change the version' : ''}>
          <Chip size="small" variant="outlined" label={d.target_version} onClick={onSet} />
        </Tooltip>
        <Tooltip title={why}>
          <Chip size="small" color={look.color} label={d.update_state === 'downloading' && !done ? `${look.label} ${d.update_progress}%` : look.label} />
        </Tooltip>
      </Stack>
      {d.update_state === 'downloading' && !done && <LinearProgress variant="determinate" value={d.update_progress} sx={{ mt: 0.5, maxWidth: 160 }} />}
      {d.update_state_at && !done && (
        <Typography variant="caption" color="text.secondary" component="div">{ago(d.update_state_at)}</Typography>
      )}
    </Box>
  )
}

/** Chooses the version the selected devices update to, or clears it. */
function TargetDialog({ value, onClose, onDone }: {
  value: { selection: Selection; count: number; platforms: Set<string> | null } | null
  onClose: () => void
  onDone: () => void
}) {
  const toast = useToast()
  const [releaseId, setReleaseId] = useState<number | ''>('')
  const [busy, setBusy] = useState(false)
  const open = value !== null
  const { data, error } = useLoad(() => (open ? get<{ releases: Release[] }>('/releases') : Promise.resolve(null)), [open])
  const choices = (data?.releases ?? [])
    .filter((r) => r.status === 'published' && r.platform !== 'win-x64-setup' && (!value?.platforms || value.platforms.has(r.platform)))
    .sort((a, b) => a.platform.localeCompare(b.platform) || b.version_code - a.version_code)
  const platforms = value?.platforms ? [...value.platforms] : []
  const noPlatform = platforms.includes('')

  const save = async () => {
    if (!value || releaseId === '') return
    setBusy(true)
    try {
      const res = await post<TargetResult>('/devices/target', { ...value.selection, release_id: releaseId })
      const r = choices.find((x) => x.id === releaseId)
      if (releaseId === 0) {
        toast(`No update for ${plural(res.set, 'device')} now`)
      } else {
        const left = [
          res.up_to_date ? `${res.up_to_date} already on it or newer` : '',
          res.other_platform ? `${res.other_platform} on another platform` : '',
        ].filter(Boolean)
        toast(`${platformNames[r?.platform ?? ''] ?? r?.platform} ${r?.version_name}: set for ${plural(res.set, 'device')}` +
          (res.notified ? `, ${res.notified} notified` : '') + (left.length ? `. Left alone: ${left.join(', ')}.` : ''),
          res.set ? 'success' : 'info')
      }
      onDone()
      onClose()
    } catch (e) {
      toast(e instanceof ApiError || e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" TransitionProps={{ onExited: () => setReleaseId('') }}>
      <DialogTitle>Will-update version for {plural(value?.count ?? 0, 'device')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {error && <ErrorBox error={error} />}
          <TextField select label="Version" value={releaseId} onChange={(e) => setReleaseId(Number(e.target.value))}
            helperText={choices.length === 0 && data ? 'No published release for these devices. Publish one on the App releases page.' : ' '}>
            {choices.map((r) => (
              <MenuItem key={r.id} value={r.id}>
                {platformNames[r.platform] ?? r.platform} {r.version_name}{r.required ? ' · required' : ''}
              </MenuItem>
            ))}
            <MenuItem value={0}><em>No update (clear the chosen version)</em></MenuItem>
          </TextField>
          <Typography variant="body2" color="text.secondary">
            {releaseId === 0
              ? 'These devices are offered no update, and update notices they haven\'t shown yet are withdrawn.'
              : 'Each device on an older version is offered this version at its next update check and gets an update notice: an app that is open shows it within a minute and downloads it. Devices already on this version or newer, or on another platform, are left as they are.'}
          </Typography>
          {noPlatform && (
            <Typography variant="body2" color="warning.main">
              Some Macs haven't checked for updates yet, so their architecture (Apple silicon or Intel) isn't known; they are left as they are.
            </Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy || releaseId === ''} onClick={save}>
          {releaseId === 0 ? 'Clear' : 'Set version'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
