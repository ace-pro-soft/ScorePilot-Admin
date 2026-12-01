import { useEffect, useState } from 'react'
import {
  Autocomplete, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, LinearProgress, MenuItem, Paper, Radio, RadioGroup, Stack, Switch, Tab, Table, TableBody, TableCell,
  TableContainer, TableHead, TablePagination, TableRow, Tabs, TextField, Tooltip, Typography,
} from '@mui/material'
import { ApiError, api, get, patch, post, put, token } from '../api'
import { useAuth } from '../auth'
import { EmptyRow, ErrorBox, Loading, PageHeader, StatusChip, ago, useAction, useLoad, when } from '../components/common'
import { ReachBox, TargetFields, emptyTarget, targetInvalid, useReach, type Target } from '../components/targeting'
import { keepFor } from './Messages'

type UserRef = { id: number; email: string }
type AudienceKind = 'all' | 'users' | 'installed'

type Release = {
  id: number
  platform: string
  version_code: number
  version_name: string
  file: string
  size: number
  sha256: string
  cert_sha256: string
  notes: string
  required: boolean
  status: 'draft' | 'published' | 'withdrawn'
  downloads: number
  uploaded_by: string
  published_at?: string | null
  created_at: string
  /** Windows: the setup program uploaded with the update zip (file). */
  setup_file: string
  setup_size: number
  setup_sha256: string
  setup_object_key: string
  setup_downloads: number
  audience: AudienceKind
  installed_from?: string | null
  installed_to?: string | null
  audience_users: UserRef[]
  object_key: string
  notify_auto: boolean
  notify_after_days: number
  notify_from: 'installed' | 'first_seen'
  notify_remind_days: number
}

type VersionCount = { version: string; devices: number }
type ReleasesResponse = {
  releases: Release[]; versions: Record<string, VersionCount[]>; package: string; cert_pinned: boolean
  /** The release the website hands out, by website platform (android, win-x64-setup, win-x64, ...). */
  website?: Record<string, number>
  storage?: { kind: 'r2' | 'local'; bucket?: string; public_links?: boolean }
}
type Preview = { devices: number; outdated: number; users: number; sample: UserRef[]; versions: VersionCount[] }

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`

const platformNames: Record<string, string> = {
  android: 'Android',
  'win-x64': 'Windows',
  'win-x64-setup': 'Windows installer (old)',
  'linux-x64': 'Linux',
  'osx-arm64': 'macOS (Apple silicon)',
  'osx-x64': 'macOS (Intel)',
}
const platformName = (platform: string) => platformNames[platform] ?? platform
/** A setup program uploaded alone (before Windows releases had both files): a website download, never an update. */
const isInstaller = (platform: string) => platform === 'win-x64-setup'

/** The website only hands out versions whose last number is even (1.2.4, 1.2.6); odd ones are updates only. */
const isEven = (version: string) => {
  const nums: number[] = []
  for (const p of version.split(/[.-]/)) {
    if (!/^\d+$/.test(p)) break
    nums.push(Number(p))
  }
  return nums.length > 0 && nums[nums.length - 1] % 2 === 0
}

/** The website platforms shown in the page header (win-x64 is the zip of the same release as win-x64-setup). */
const websiteNames: [string, string][] = [
  ['android', 'Android'], ['win-x64-setup', 'Windows'], ['osx-arm64', 'macOS (Apple silicon)'], ['osx-x64', 'macOS (Intel)'], ['linux-x64', 'Linux'],
]

const day = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''

/** "YYYY-MM-DD" in the admin's time zone, for a date input. */
const toDateInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** Local midnight of a date input, as an ISO timestamp (null when empty). */
const fromDateInput = (v: string) => (v ? new Date(`${v}T00:00:00`).toISOString() : null)

function audienceLabel(r: Pick<Release, 'audience' | 'installed_from' | 'installed_to' | 'audience_users'>) {
  switch (r.audience) {
    case 'users':
      return `${r.audience_users.length} chosen ${r.audience_users.length === 1 ? 'user' : 'users'}`
    case 'installed':
      if (r.installed_from && r.installed_to) return `Installed ${day(r.installed_from)} – before ${day(r.installed_to)}`
      if (r.installed_from) return `Installed on or after ${day(r.installed_from)}`
      return `Installed before ${day(r.installed_to)}`
    default:
      return 'Everyone'
  }
}

function AudienceChip({ release }: { release: Release }) {
  const label = audienceLabel(release)
  const chip = <Chip size="small" variant={release.audience === 'all' ? 'outlined' : 'filled'}
    color={release.audience === 'all' ? 'default' : 'info'} label={label} />
  if (release.audience !== 'users') return chip
  const names = release.audience_users.slice(0, 15).map((u) => u.email).join('\n')
  const more = release.audience_users.length > 15 ? `\n…and ${release.audience_users.length - 15} more` : ''
  return <Tooltip title={<span style={{ whiteSpace: 'pre-line' }}>{names + more}</span>}><span>{chip}</span></Tooltip>
}

/** The files the Android and desktop apps update themselves from (docs/app-updates.md in the backend). */
export default function Releases() {
  const { can } = useAuth()
  const writable = can('ops.write')
  const { run, busy } = useAction()
  const { data, error, loading, reload } = useLoad(() => get<ReleasesResponse>('/releases'))
  const [uploadOpen, setUploadOpen] = useState(false)
  const [editing, setEditing] = useState<Release | null>(null)
  const [targeting, setTargeting] = useState<Release | null>(null)
  const [notifying, setNotifying] = useState<Release | null>(null)
  const [following, setFollowing] = useState<Release | null>(null)
  if (loading && !data) return error ? <ErrorBox error={error} onRetry={reload} /> : <Loading />
  const releases = data?.releases ?? []
  // What the website hands out: per platform, the newest published release for everyone with an even version.
  const websiteIds = new Set(Object.values(data?.website ?? {}))
  const website = websiteNames.flatMap(([key, name]) => {
    const r = releases.find((x) => x.id === data?.website?.[key])
    return r ? [`${name} ${r.version_name}`] : []
  })
  const onVersion = (r: Release) => data?.versions?.[r.platform]?.find((v) => v.version === r.version_name)?.devices ?? 0

  const act = (r: Release, action: 'publish' | 'withdraw', ok: string) =>
    run(() => post(`/releases/${r.id}/${action}`), ok).then((done) => { if (done) reload() })
  const remove = (r: Release) =>
    run(() => api('DELETE', `/releases/${r.id}`), 'Release deleted').then((done) => { if (done) reload() })

  return (
    <>
      <PageHeader
        title="App releases"
        subtitle={[
          `Website download (newest even version): ${website.length > 0 ? website.join(' · ') : 'none yet'}`,
          data?.storage?.kind === 'r2' ? `Storage: Cloudflare R2 (${data.storage.bucket})` : 'Storage: this server',
        ].filter(Boolean).join('  ·  ')}
        actions={writable && <Button variant="contained" onClick={() => setUploadOpen(true)}>Upload</Button>}
      />
      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Platform</TableCell>
              <TableCell>Version</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Offered to</TableCell>
              <TableCell align="right">Size</TableCell>
              <TableCell align="right"><Tooltip title="Devices that last reported this version"><span>On it now</span></Tooltip></TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {releases.length === 0 && <EmptyRow cols={7} text="No releases yet." />}
            {releases.map((r) => (
              <TableRow key={r.id} hover>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{platformName(r.platform)}</TableCell>
                <TableCell>
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <Tooltip title={r.notes ? <span style={{ whiteSpace: 'pre-line' }}>{r.notes}</span> : ''}>
                      <Typography fontWeight={600}>{r.version_name}</Typography>
                    </Tooltip>
                    {websiteIds.has(r.id) && (
                      <Tooltip title="The website hands this out: the newest published version for everyone that ends in an even number">
                        <Chip size="small" color="success" label="website" />
                      </Tooltip>
                    )}
                    {!isInstaller(r.platform) && !isEven(r.version_name) && (
                      <Tooltip title="Odd version: installed apps get it as an update, the website keeps the newest even version">
                        <Chip size="small" variant="outlined" label="update only" />
                      </Tooltip>
                    )}
                  </Stack>
                  <Tooltip title={`${r.file}${r.setup_file ? ` + ${r.setup_file}` : ''} · SHA-256 ${r.sha256} · uploaded ${when(r.created_at)} by ${r.uploaded_by}`}>
                    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                      code {r.version_code}{r.published_at ? ` · ${day(r.published_at)}` : ''}
                    </Typography>
                  </Tooltip>
                </TableCell>
                <TableCell>
                  <Stack direction="row" spacing={0.5}>
                    <StatusChip status={r.status} />
                    {r.required && <Chip size="small" color="warning" label="required" />}
                    {r.notify_auto && (
                      <Tooltip title={autoLabel(r)}><Chip size="small" color="info" variant="outlined" label="auto notify" /></Tooltip>
                    )}
                  </Stack>
                </TableCell>
                <TableCell>{isInstaller(r.platform) ? '–' : <AudienceChip release={r} />}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {r.setup_file ? (
                    <>
                      <Typography variant="body2">zip {mb(r.size)} · setup {mb(r.setup_size)}</Typography>
                      <Typography variant="caption" color="text.secondary" component="div">
                        {r.downloads} zip · {r.setup_downloads} setup {r.setup_downloads === 1 ? 'download' : 'downloads'}{r.object_key ? ' · R2' : ''}
                      </Typography>
                    </>
                  ) : (
                    <>
                      <Typography variant="body2">{mb(r.size)}</Typography>
                      <Typography variant="caption" color="text.secondary">{r.downloads} {r.downloads === 1 ? 'download' : 'downloads'}{r.object_key ? ' · R2' : ''}</Typography>
                    </>
                  )}
                </TableCell>
                <TableCell align="right">{isInstaller(r.platform) ? '–' : onVersion(r)}</TableCell>
                <TableCell align="right" sx={{ width: 250, minWidth: 210, '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                  <Stack direction="row" useFlexGap flexWrap="wrap" justifyContent="flex-end" columnGap={0.5}>
                    {r.status !== 'draft' && !isInstaller(r.platform) && <Button size="small" onClick={() => setFollowing(r)}>Progress</Button>}
                    {writable && r.status === 'published' && !isInstaller(r.platform) && <Button size="small" onClick={() => setNotifying(r)}>Notify</Button>}
                  {writable && <>
                    <Button size="small" onClick={() => setEditing(r)}>Edit</Button>
                    {r.status !== 'withdrawn' && !isInstaller(r.platform) && <Button size="small" onClick={() => setTargeting(r)}>Audience</Button>}
                    {r.status !== 'published' && (
                      <Button size="small" variant="contained" disabled={busy}
                        onClick={() => act(r, 'publish', `${platformName(r.platform)} ${r.version_name} is now offered to: ${audienceLabel(r).toLowerCase()}`)}>Publish</Button>
                    )}
                    {r.status === 'published' && (
                      <Button size="small" color="warning" disabled={busy}
                        onClick={() => act(r, 'withdraw', `${platformName(r.platform)} ${r.version_name} withdrawn`)}>Withdraw</Button>
                    )}
                    {r.status !== 'published' && (
                      <Button size="small" color="error" disabled={busy} onClick={() => remove(r)}>Delete</Button>
                    )}
                  </>}
                  </Stack>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} onDone={reload} />
      <EditDialog release={editing} onClose={() => setEditing(null)} onDone={reload} />
      <AudienceDialog release={targeting} onClose={() => setTargeting(null)} onDone={reload} />
      <NotifyDialog release={notifying} onClose={() => setNotifying(null)} onDone={reload} />
      <ProgressDialog release={following} onClose={() => setFollowing(null)} />
    </>
  )
}

function autoLabel(r: Release) {
  const from = r.notify_from === 'first_seen' ? 'first seen' : 'installed'
  const when = r.notify_after_days ? `${r.notify_after_days} ${r.notify_after_days === 1 ? 'day' : 'days'} after it was ${from}` : 'as soon as it is online'
  const remind = r.notify_remind_days ? `, again every ${r.notify_remind_days} ${r.notify_remind_days === 1 ? 'day' : 'days'} until updated` : ', once'
  return `Each outdated device in the audience is notified ${when}${remind}`
}

/** Tells devices about a published release: now (chosen devices) or automatically. */
function NotifyDialog({ release, onClose, onDone }: { release: Release | null; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction()
  const [tab, setTab] = useState(0)
  const [loadedId, setLoadedId] = useState<number | null>(null)
  const [target, setTarget] = useState<Target>(emptyTarget())
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [hours, setHours] = useState(168)
  const [auto, setAuto] = useState(false)
  const [afterDays, setAfterDays] = useState(0)
  const [from, setFrom] = useState<'installed' | 'first_seen'>('installed')
  const [remindDays, setRemindDays] = useState(0)
  if (release && loadedId !== release.id) {
    setLoadedId(release.id)
    setTab(0); setTarget(emptyTarget()); setTitle(''); setBody(''); setHours(168)
    setAuto(release.notify_auto); setAfterDays(release.notify_after_days); setFrom(release.notify_from || 'installed')
    setRemindDays(release.notify_remind_days)
  }
  const invalid = targetInvalid(target)
  const { reach, error } = useReach(release && tab === 0 ? `/releases/${release.id}/notify/preview` : null, target, invalid)
  const name = release ? `${platformName(release.platform)} ${release.version_name}` : ''
  const send = () => run(() => post(`/releases/${release!.id}/notify`, { title, body, target, expires_hours: hours }),
    `Update notification sent to ${reach?.devices ?? 0} devices`).then((ok) => { if (ok) { onDone(); onClose() } })
  const saveAuto = () => run(() => put(`/releases/${release!.id}/notify/auto`, { auto, after_days: afterDays, from, remind_days: remindDays }),
    auto ? 'Automatic notification on' : 'Automatic notification off').then((ok) => { if (ok) { onDone(); onClose() } })
  const days = (v: string) => Math.max(0, Math.min(365, Math.floor(Number(v) || 0)))

  return (
    <Dialog open={release !== null} onClose={onClose} fullWidth maxWidth="sm" TransitionProps={{ onExited: () => setLoadedId(null) }}>
      <DialogTitle>Tell devices about {name}</DialogTitle>
      <DialogContent>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
          <Tab label="Send now" />
          <Tab label="Automatic" />
        </Tabs>
        {tab === 0 && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              Only devices in the release's audience that run an older version get it. The app then shows the update.
            </Typography>
            <TargetFields value={target} onChange={setTarget} />
            <TextField label="Title" placeholder="Update available" value={title} onChange={(e) => setTitle(e.target.value)} inputProps={{ maxLength: 120 }} />
            <TextField label="Message" placeholder={`XWillWin ${release?.version_name ?? ''} is ready to install. (+ what's new)`} value={body}
              onChange={(e) => setBody(e.target.value)} multiline minRows={2} inputProps={{ maxLength: 1000 }} />
            <TextField select size="small" label="Deliver until" value={hours} onChange={(e) => setHours(Number(e.target.value))} sx={{ maxWidth: 220 }}>
              {keepFor.map((k) => <MenuItem key={k.hours} value={k.hours}>{k.label}</MenuItem>)}
            </TextField>
            <ReachBox reach={reach} error={error} invalid={invalid} what="Goes to" />
          </Stack>
        )}
        {tab === 1 && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              Each device in the audience that is still below {release?.version_name} gets an update notification when it is due,
              the next time the app is open. Leave it on while the release is current.
            </Typography>
            <FormControlLabel control={<Switch checked={auto} onChange={(e) => setAuto(e.target.checked)} />} label="Notify automatically" />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
              <TextField size="small" type="number" label="Wait (days)" value={afterDays} disabled={!auto} sx={{ width: 130 }}
                inputProps={{ min: 0, max: 365 }} onChange={(e) => setAfterDays(days(e.target.value))} />
              <TextField select size="small" label="after the device was" value={from} disabled={!auto} sx={{ minWidth: 200 }}
                onChange={(e) => setFrom(e.target.value as 'installed' | 'first_seen')}>
                <MenuItem value="installed">installed</MenuItem>
                <MenuItem value="first_seen">first seen (first online)</MenuItem>
              </TextField>
            </Stack>
            <TextField size="small" type="number" label="Remind every (days, 0 = once)" value={remindDays} disabled={!auto} sx={{ maxWidth: 240 }}
              inputProps={{ min: 0, max: 365 }} onChange={(e) => setRemindDays(days(e.target.value))} />
            {auto && (
              <Typography variant="body2">
                {autoLabel({ ...release!, notify_after_days: afterDays, notify_from: from, notify_remind_days: remindDays })}.
              </Typography>
            )}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {tab === 0
          ? <Button variant="contained" disabled={busy || invalid || !reach?.devices} onClick={send}>Send{reach ? ` to ${reach.devices}` : ''}</Button>
          : <Button variant="contained" disabled={busy} onClick={saveAuto}>Save</Button>}
      </DialogActions>
    </Dialog>
  )
}

type Funnel = {
  audience: number; outdated: number; offered: number; notified: number; shown: number; opened: number; later: number
  downloading: number; downloaded: number; failed: number; installed: number
}
type DeviceProgress = {
  device_id: number; state: string; progress: number; error: string; state_at: string; offered_at?: string | null
  notified_at?: string | null; notify_count: number; shown_at?: string | null; opened_at?: string | null
  downloaded_at?: string | null; installed_at?: string | null; failed_at?: string | null; updated_at: string
  device_ref: string; device_name: string; os_name: string; os_version: string; app_version: string
  user_id: number | null; email: string; last_seen_at: string; online: boolean
}

const stateLook: Record<string, { label: string; color: 'default' | 'info' | 'warning' | 'success' | 'error' }> = {
  offered: { label: 'offered', color: 'default' }, notified: { label: 'notified', color: 'info' },
  opened: { label: 'opened', color: 'info' }, later: { label: 'later', color: 'default' },
  downloading: { label: 'downloading', color: 'warning' }, downloaded: { label: 'downloaded', color: 'warning' },
  installing: { label: 'installing', color: 'warning' }, failed: { label: 'failed', color: 'error' },
  installed: { label: 'installed', color: 'success' }, '': { label: 'notice sent', color: 'default' },
}

/** Follows a release on the devices, from offered to installed. */
function ProgressDialog({ release, onClose }: { release: Release | null; onClose: () => void }) {
  const [state, setState] = useState('')
  const [page, setPage] = useState(0)
  const id = release?.id
  const { data, error, loading, reload } = useLoad(
    () => (id ? get<{ funnel: Funnel; devices: DeviceProgress[]; total: number }>(`/releases/${id}/progress?state=${state}&page=${page + 1}&per_page=25`) : Promise.resolve(null)),
    [id, state, page])
  useEffect(() => {
    if (!id) return
    const t = setInterval(() => reload(), 15_000)
    return () => clearInterval(t)
  }, [id, reload])
  const f = data?.funnel
  const steps: [string, string, number | undefined, string][] = [
    ['In the audience', 'Reporting devices of this platform in the audience', f?.audience, ''],
    ['Older version', 'Of those, running a version below this one', f?.outdated, ''],
    ['Offered', 'Their update check returned this release', f?.offered, 'offered'],
    ['Notified', 'An update notification was sent', f?.notified, 'notified'],
    ['Shown', 'The app showed the notification', f?.shown, ''],
    ['Opened', 'The user opened the update', f?.opened, 'opened'],
    ['Downloading', 'Downloading now', f?.downloading, 'downloading'],
    ['Downloaded', 'Downloaded and verified', f?.downloaded, 'downloaded'],
    ['Failed', 'The last attempt failed', f?.failed, 'failed'],
    ['Later', 'The user put it off', f?.later, 'later'],
    ['Installed', 'Now runs this version or newer', f?.installed, 'installed'],
  ]
  return (
    <Dialog open={release !== null} onClose={onClose} fullWidth maxWidth="lg"
      TransitionProps={{ onExited: () => { setState(''); setPage(0) } }}>
      <DialogTitle>{release ? `${platformName(release.platform)} ${release.version_name}: update progress` : ''}</DialogTitle>
      <DialogContent>
        {error && <ErrorBox error={error} onRetry={reload} />}
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 2 }}>
          {steps.map(([label, tip, n, filter]) => (
            <Tooltip key={label} title={tip}>
              <Chip label={`${label}: ${n ?? '…'}`} variant={state === filter && filter ? 'filled' : 'outlined'}
                color={label === 'Installed' ? 'success' : label === 'Failed' && n ? 'error' : 'default'}
                onClick={filter ? () => { setPage(0); setState(state === filter ? '' : filter) } : undefined} />
            </Tooltip>
          ))}
          <Chip label="Not installed yet" variant={state === 'pending' ? 'filled' : 'outlined'}
            onClick={() => { setPage(0); setState(state === 'pending' ? '' : 'pending') }} />
        </Stack>
        {loading && !data ? <Loading /> : (
          <TableContainer component={Paper} variant="outlined">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Device</TableCell><TableCell>Account</TableCell><TableCell>Runs</TableCell><TableCell>State</TableCell>
                  <TableCell align="right">Notified</TableCell><TableCell>Changed</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data?.devices.length === 0 && <EmptyRow cols={6} text="No devices in this state yet. Devices appear once their update check offers the release or a notification is sent." />}
                {data?.devices.map((d) => {
                  const look = stateLook[d.state] ?? { label: d.state, color: 'default' as const }
                  return (
                    <TableRow key={d.device_id} hover>
                      <TableCell>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Box sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, bgcolor: d.online ? 'success.main' : 'grey.500' }} title={d.online ? 'online' : 'offline'} />
                          <Box>
                            <Typography variant="body2">{d.device_name || d.os_name || 'device'}</Typography>
                            <Typography variant="caption" color="text.secondary">{[d.os_name, d.os_version].filter(Boolean).join(' ')}</Typography>
                          </Box>
                        </Stack>
                      </TableCell>
                      <TableCell>{d.email || <Typography variant="body2" color="text.secondary">guest</Typography>}</TableCell>
                      <TableCell>{d.app_version || '–'}</TableCell>
                      <TableCell sx={{ minWidth: 160 }}>
                        <Chip size="small" color={look.color} label={look.label} />
                        {d.state === 'downloading' && <LinearProgress variant="determinate" value={d.progress} sx={{ mt: 0.5 }} />}
                        {d.state === 'failed' && d.error && <Typography variant="caption" color="error" component="div">{d.error}</Typography>}
                      </TableCell>
                      <TableCell align="right">{d.notify_count || '–'}</TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}><Tooltip title={when(d.updated_at)}><span>{ago(d.updated_at)}</span></Tooltip></TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        <TablePagination component="div" count={data?.total ?? 0} page={page} rowsPerPage={25} rowsPerPageOptions={[25]} onPageChange={(_, p) => setPage(p)} />
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
    </Dialog>
  )
}

/** Uploads with XMLHttpRequest, which (unlike fetch) reports upload progress. */
function uploadRelease(form: FormData, onProgress: (pct: number) => void): Promise<{ release: Release }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/admin/api/releases')
    const t = token.get()
    if (t) xhr.setRequestHeader('Authorization', `Bearer ${t}`)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)) }
    xhr.onload = () => {
      let data: any = {}
      try { data = JSON.parse(xhr.responseText || '{}') } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data)
      else reject(new ApiError(xhr.status, data.error ?? 'error', data.message ?? `HTTP ${xhr.status}`))
    }
    xhr.onerror = () => reject(new Error('Upload failed: network error'))
    xhr.send(form)
  })
}

const windowsFile = /^(?:XWillWin|ScorePilot)-(\d{1,3}\.\d{1,2}\.\d{1,2})-win-x64(-setup\.exe|\.zip)$/

/** What is wrong with the chosen files, or '' (the server checks again). */
function uploadProblem(files: File[]) {
  if (files.length === 0) return ''
  const win = files.map((f) => f.name.match(windowsFile))
  if (win.some(Boolean)) {
    const zip = win.find((m) => m?.[2] === '.zip')
    const setup = win.find((m) => m?.[2] === '-setup.exe')
    if (files.length !== 2 || !zip || !setup) return 'Windows needs both files: XWillWin-x.y.z-win-x64-setup.exe and XWillWin-x.y.z-win-x64.zip.'
    if (zip[1] !== setup[1]) return `The setup program is ${setup[1]} but the zip is ${zip[1]}. Choose both files of the same version.`
    return ''
  }
  return files.length > 1 ? 'Choose one file. Only Windows takes two (the setup program and the zip).' : ''
}

function UploadDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { run } = useAction()
  const [files, setFiles] = useState<File[]>([])
  const [notes, setNotes] = useState('')
  const [required, setRequired] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const problem = uploadProblem(files)
  const version = files.map((f) => f.name.match(windowsFile)?.[1]).find(Boolean)
  const close = () => {
    if (progress !== null) return
    setFiles([]); setNotes(''); setRequired(false)
    onClose()
  }
  // Each pick adds to the chosen files (a file of the same name replaces the earlier one).
  const pick = (picked: File[]) =>
    setFiles((prev) => [...prev.filter((p) => !picked.some((n) => n.name === p.name)), ...picked])
  const submit = async () => {
    if (files.length === 0 || problem) return
    const form = new FormData()
    for (const f of files) form.append('file', f)
    form.append('notes', notes)
    form.append('required', String(required))
    setProgress(0)
    const ok = await run(() => uploadRelease(form, setProgress), 'Uploaded as a draft')
    setProgress(null)
    if (ok) { onDone(); setFiles([]); setNotes(''); setRequired(false); onClose() }
  }
  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>Upload a release</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Box>
            <Button variant="outlined" component="label" disabled={progress !== null}>
              {files.length ? 'Add file' : 'Choose files'}
              <input hidden type="file" multiple accept=".apk,.zip,.exe,.AppImage,.dmg,application/vnd.android.package-archive,application/zip"
                onChange={(e) => { pick(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            {files.length > 0 && (
              <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mt: 1 }}>
                {files.map((f) => (
                  <Chip key={f.name} label={`${f.name} · ${mb(f.size)}`} disabled={progress !== null}
                    onDelete={() => setFiles((prev) => prev.filter((p) => p.name !== f.name))} />
                ))}
              </Stack>
            )}
            <Typography variant="body2" color={problem ? 'error' : 'text.secondary'} sx={{ mt: 1 }}>
              {problem || (files.length === 0
                ? 'Android: the APK. Windows: both files of one version, XWillWin-1.2.3-win-x64-setup.exe (website download) and XWillWin-1.2.3-win-x64.zip (what the app updates from). macOS and Linux: the .dmg or .AppImage.'
                : version && !isEven(version)
                  ? `${version} is an odd version: installed apps get it as an update; the website keeps the newest even version.`
                  : '')}
            </Typography>
          </Box>
          <TextField label="What's new" value={notes} onChange={(e) => setNotes(e.target.value)} multiline minRows={3}
            inputProps={{ maxLength: 4000 }} />
          <FormControlLabel control={<Switch checked={required} onChange={(e) => setRequired(e.target.checked)} />}
            label="Required" />
          {progress !== null && (
            <Box>
              <LinearProgress variant="determinate" value={progress} />
              <Typography variant="caption" color="text.secondary">{progress < 100 ? `Uploading ${progress}%` : 'Checking the file…'}</Typography>
            </Box>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={progress !== null}>Cancel</Button>
        <Button variant="contained" disabled={files.length === 0 || !!problem || progress !== null} onClick={submit}>Upload</Button>
      </DialogActions>
    </Dialog>
  )
}

function EditDialog({ release, onClose, onDone }: { release: Release | null; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction()
  const [notes, setNotes] = useState('')
  const [required, setRequired] = useState(false)
  const [loadedId, setLoadedId] = useState<number | null>(null)
  if (release && loadedId !== release.id) {
    setLoadedId(release.id)
    setNotes(release.notes)
    setRequired(release.required)
  }
  return (
    <Dialog open={release !== null} onClose={onClose} fullWidth maxWidth="sm" TransitionProps={{ onExited: () => setLoadedId(null) }}>
      <DialogTitle>Edit {release?.version_name}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField label="What's new" value={notes} onChange={(e) => setNotes(e.target.value)} multiline minRows={3} inputProps={{ maxLength: 4000 }} />
          <FormControlLabel control={<Switch checked={required} onChange={(e) => setRequired(e.target.checked)} />}
            label="Required" />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy}
          onClick={() => run(() => patch(`/releases/${release!.id}`, { notes, required }), 'Release updated').then((ok) => { if (ok) { onDone(); onClose() } })}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/** Who sees a release in the app's update bar: everyone, chosen users, or devices by install date. */
function AudienceDialog({ release, onClose, onDone }: { release: Release | null; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction()
  const [loadedId, setLoadedId] = useState<number | null>(null)
  const [kind, setKind] = useState<AudienceKind>('all')
  const [users, setUsers] = useState<UserRef[]>([])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<UserRef[]>([])
  const [searching, setSearching] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewError, setPreviewError] = useState('')

  if (release && loadedId !== release.id) {
    setLoadedId(release.id)
    setKind(release.audience || 'all')
    setUsers(release.audience_users)
    setFrom(toDateInput(release.installed_from))
    setTo(toDateInput(release.installed_to))
    setPreview(null)
    setPreviewError('')
  }

  const body = { audience: kind, user_ids: users.map((u) => u.id), installed_from: fromDateInput(from), installed_to: fromDateInput(to) }
  const invalid = (kind === 'users' && users.length === 0)
    || (kind === 'installed' && !from && !to)
    || (kind === 'installed' && !!from && !!to && from >= to)
  const bodyKey = JSON.stringify(body)

  // Search accounts by email as the admin types.
  useEffect(() => {
    if (!release || kind !== 'users') return
    const q = query.trim()
    if (q.length < 2) { setOptions([]); return }
    let live = true
    setSearching(true)
    const t = setTimeout(() => {
      get<{ users: UserRef[] }>(`/users?per_page=10&q=${encodeURIComponent(q)}`)
        .then((d) => { if (live) setOptions(d.users.map((u) => ({ id: u.id, email: u.email }))) })
        .catch(() => { if (live) setOptions([]) })
        .finally(() => { if (live) setSearching(false) })
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [release, kind, query])

  // Recount the reach whenever the audience changes.
  useEffect(() => {
    if (!release || invalid) { setPreview(null); return }
    let live = true
    const t = setTimeout(() => {
      post<Preview>(`/releases/${release.id}/audience/preview`, JSON.parse(bodyKey))
        .then((p) => { if (live) { setPreview(p); setPreviewError('') } })
        .catch((e) => { if (live) { setPreview(null); setPreviewError(e.message) } })
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [release, bodyKey, invalid])

  const save = () => run(() => put(`/releases/${release!.id}/audience`, body), 'Audience saved')
    .then((ok) => { if (ok) { onDone(); onClose() } })

  return (
    <Dialog open={release !== null} onClose={onClose} fullWidth maxWidth="sm" TransitionProps={{ onExited: () => setLoadedId(null) }}>
      <DialogTitle>Who gets {release ? `${platformName(release.platform)} ${release.version_name}` : ''}?</DialogTitle>
      <DialogContent>
        <RadioGroup value={kind} onChange={(e) => setKind(e.target.value as AudienceKind)}>
          <FormControlLabel value="all" control={<Radio />} label="Everyone" />
          <FormControlLabel value="users" control={<Radio />} label="Chosen users" />
          {kind === 'users' && (
            <Autocomplete
              multiple sx={{ ml: 4, mb: 1 }}
              options={options}
              value={users}
              loading={searching}
              filterOptions={(x) => x}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              getOptionLabel={(u) => u.email}
              onChange={(_, v) => setUsers(v)}
              inputValue={query}
              onInputChange={(_, v, reason) => { if (reason !== 'reset') setQuery(v) }}
              noOptionsText={query.trim().length < 2 ? 'Type at least 2 letters of an email' : 'No matching users'}
              renderInput={(params) => (
                <TextField {...params} size="small" label="Search users by email" placeholder={users.length ? '' : 'name@example.com'}
                  InputProps={{ ...params.InputProps, endAdornment: <>{searching ? <CircularProgress size={16} /> : null}{params.InputProps.endAdornment}</> }} />
              )}
            />
          )}
          <FormControlLabel value="installed" control={<Radio />} label="Devices installed in a date range" />
          {kind === 'installed' && (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ ml: 4, mb: 1, mt: 0.5 }}>
              <TextField type="date" size="small" label="Installed on or after" value={from} onChange={(e) => setFrom(e.target.value)}
                InputLabelProps={{ shrink: true }} />
              <TextField type="date" size="small" label="Installed before" value={to} onChange={(e) => setTo(e.target.value)}
                InputLabelProps={{ shrink: true }} error={!!from && !!to && from >= to} />
            </Stack>
          )}
        </RadioGroup>
        <Paper variant="outlined" sx={{ p: 1.5, mt: 2, bgcolor: 'action.hover' }}>
          {invalid && <Typography variant="body2" color="text.secondary">{kind === 'users' ? 'Choose at least one user' : 'Set a date range'}</Typography>}
          {!invalid && previewError && <Typography variant="body2" color="error">{previewError}</Typography>}
          {!invalid && !previewError && !preview && <Typography variant="body2" color="text.secondary">Counting…</Typography>}
          {!invalid && preview && (
            <>
              <Typography variant="body2">
                <b>{preview.devices}</b> {preview.devices === 1 ? 'device' : 'devices'} · <b>{preview.outdated}</b> will update
                {' '}· <b>{preview.users}</b> {preview.users === 1 ? 'account' : 'accounts'}
              </Typography>
              {preview.versions.length > 0 && (
                <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" sx={{ mt: 1 }}>
                  {preview.versions.map((v) => <Chip key={v.version} size="small" variant="outlined" label={`${v.version} · ${v.devices}`} />)}
                </Stack>
              )}
              {preview.sample.length > 0 && kind !== 'users' && (
                <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
                  {preview.sample.map((u) => u.email).join(', ')}{preview.users > preview.sample.length ? ', …' : ''}
                </Typography>
              )}
            </>
          )}
        </Paper>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy || invalid} onClick={save}>Save audience</Button>
      </DialogActions>
    </Dialog>
  )
}
