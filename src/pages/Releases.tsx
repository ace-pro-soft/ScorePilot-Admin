import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, Link, MenuItem, Paper,
  Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import { ApiError, api, get, patch, post, put, token } from '../api'
import { useAuth } from '../auth'
import { EmptyRow, ErrorBox, Loading, PageHeader, StatusChip, useAction, useLoad, when } from '../components/common'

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
  /** Chosen by hand as its platform's website download. */
  website_chosen: boolean
  object_key: string
}

type VersionCount = { version: string; devices: number }
type ReleasesResponse = {
  releases: Release[]; versions: Record<string, VersionCount[]>; package: string; cert_pinned: boolean
  /** Per release id: devices set to update to it on the Devices page, and of those, not on it yet. */
  targets?: Record<string, { chosen: number; waiting: number; default: number }>
  /** Each platform's default update for devices with no version of their own (set on the Devices page). */
  defaults?: { platform: string; release_id: number; after_days: number }[]
  /** The release the website hands out, by website platform (android, win-x64-setup, win-x64, ...). */
  website?: Record<string, number>
  /** Per release platform, what the website would hand out with none chosen by hand (the newest even version). */
  website_auto?: Record<string, number>
  storage?: { kind: 'r2' | 'local'; bucket?: string; public_links?: boolean }
}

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

/**
 * The files the Android and desktop apps update from (docs/app-updates.md in the backend). A published release
 * can be chosen for devices on the Devices page; the website hands out the newest even version.
 */
export default function Releases() {
  const { can } = useAuth()
  const writable = can('ops.write')
  const { run, busy } = useAction()
  const { data, error, loading, reload } = useLoad(() => get<ReleasesResponse>('/releases'))
  const [uploadOpen, setUploadOpen] = useState(false)
  const [editing, setEditing] = useState<Release | null>(null)
  if (loading && !data) return error ? <ErrorBox error={error} onRetry={reload} /> : <Loading />
  const releases = data?.releases ?? []
  // What the website hands out: per platform, the newest published release with an even version.
  const websiteIds = new Set(Object.values(data?.website ?? {}))
  const website = websiteNames.flatMap(([key, name]) => {
    const r = releases.find((x) => x.id === data?.website?.[key])
    return r ? [`${name} ${r.version_name}${r.website_chosen ? ' (chosen)' : ''}`] : []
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
          `Website download: ${website.length > 0 ? website.join(' · ') : 'none yet'}`,
          data?.storage?.kind === 'r2' ? `Storage: Cloudflare R2 (${data.storage.bucket})` : 'Storage: this server',
        ].filter(Boolean).join('  ·  ')}
        actions={writable && <Button variant="contained" onClick={() => setUploadOpen(true)}>Upload</Button>}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mt: -2, mb: 2 }}>
        Installed apps update only to the version chosen for them on the <Link component={RouterLink} to="/devices">Devices</Link> page.
      </Typography>
      <WebsitePanel releases={releases} auto={data?.website_auto ?? {}} writable={writable} onDone={reload} />
      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Platform</TableCell>
              <TableCell>Version</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Size</TableCell>
              <TableCell align="right"><Tooltip title="Devices that last reported this version"><span>On it now</span></Tooltip></TableCell>
              <TableCell align="right"><Tooltip title="Devices that will update to this version and don't run it yet: set to it on the Devices page, or following it as the default"><span>Will update</span></Tooltip></TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {releases.length === 0 && <EmptyRow cols={7} text="No releases yet." />}
            {releases.map((r) => {
              const target = data?.targets?.[String(r.id)]
              const asDefault = data?.defaults?.find((d) => d.release_id === r.id)
              return (
                <TableRow key={r.id} hover>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{platformName(r.platform)}</TableCell>
                  <TableCell>
                    <Stack direction="row" spacing={0.75} alignItems="center">
                      <Tooltip title={r.notes ? <span style={{ whiteSpace: 'pre-line' }}>{r.notes}</span> : ''}>
                        <Typography fontWeight={600}>{r.version_name}</Typography>
                      </Tooltip>
                      {websiteIds.has(r.id) && (
                        <Tooltip title={r.website_chosen ? 'The website hands this out: chosen by hand' : 'The website hands this out: the newest published version that ends in an even number'}>
                          <Chip size="small" color="success" label="website" />
                        </Tooltip>
                      )}
                      {asDefault && (
                        <Tooltip title={`Default update: devices with no version of their own get it ${asDefault.after_days ? `${asDefault.after_days} days after install` : 'right after install'} (set on the Devices page)`}>
                          <Chip size="small" color="info" variant="outlined" label="default" />
                        </Tooltip>
                      )}
                      {!isInstaller(r.platform) && !isEven(r.version_name) && (
                        <Tooltip title="Odd version: installed apps get it only as an update; the website keeps the newest even version">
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
                    </Stack>
                  </TableCell>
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
                  <TableCell align="right">
                    {isInstaller(r.platform) ? '–' : (
                      <Tooltip title={[
                        target?.chosen ? `${target.waiting} set to it on the Devices page (${target.chosen - target.waiting} of those already on it)` : '',
                        target?.default ? `${target.default} with no version of their own, as the default (once due)` : '',
                      ].filter(Boolean).join('; ')}>
                        <span>{(target?.waiting ?? 0) + (target?.default ?? 0)}</span>
                      </Tooltip>
                    )}
                  </TableCell>
                  <TableCell align="right" sx={{ width: 220, minWidth: 180, '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                    {writable && (
                      <Stack direction="row" useFlexGap flexWrap="wrap" justifyContent="flex-end" columnGap={0.5}>
                        <Button size="small" onClick={() => setEditing(r)}>Edit</Button>
                        {r.status !== 'published' && (
                          <Button size="small" variant="contained" disabled={busy}
                            onClick={() => act(r, 'publish', isInstaller(r.platform)
                              ? `${platformName(r.platform)} ${r.version_name} published`
                              : `${platformName(r.platform)} ${r.version_name} published: choose it for devices on the Devices page`)}>Publish</Button>
                        )}
                        {r.status === 'published' && (
                          <Button size="small" color="warning" disabled={busy}
                            onClick={() => act(r, 'withdraw', `${platformName(r.platform)} ${r.version_name} withdrawn`)}>Withdraw</Button>
                        )}
                        {r.status !== 'published' && (
                          <Button size="small" color="error" disabled={busy} onClick={() => remove(r)}>Delete</Button>
                        )}
                      </Stack>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} onDone={reload} />
      <EditDialog release={editing} onClose={() => setEditing(null)} onDone={reload} />
    </>
  )
}

/** The release platforms whose website download can be chosen (a Windows release brings its setup program and zip). */
const websiteChoices = ['win-x64', 'android', 'osx-arm64', 'osx-x64', 'linux-x64']

/** Per platform, the release the website hands out: automatic (the newest even version) or chosen by hand. */
function WebsitePanel({ releases, auto, writable, onDone }: {
  releases: Release[]; auto: Record<string, number>; writable: boolean; onDone: () => void
}) {
  const { run, busy } = useAction()
  const platforms = websiteChoices.filter((p) => releases.some((r) => r.platform === p && r.status === 'published'))
  if (platforms.length === 0) return null
  const choose = (p: string, id: number, options: Release[]) => {
    const r = options.find((x) => x.id === id)
    const ok = r
      ? `The website now hands out ${platformName(p)} ${r.version_name}`
      : `The website hands out the newest even ${platformName(p)} version again`
    run(() => put('/releases/website', { platform: p, release_id: id }), ok).then((done) => { if (done) onDone() })
  }
  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 1.5 }}>Website download</Typography>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} useFlexGap flexWrap="wrap">
        {platforms.map((p) => {
          // Newest first; a Windows release needs its setup program, which is what the website hands out.
          const options = releases
            .filter((r) => r.platform === p && r.status === 'published' && (p !== 'win-x64' || r.setup_file))
            .sort((a, b) => b.version_code - a.version_code)
          const chosen = options.find((r) => r.website_chosen)
          const automatic = releases.find((r) => r.id === auto[p])
          return (
            <TextField key={p} select size="small" label={platformName(p)} value={chosen?.id ?? 0} disabled={!writable || busy}
              sx={{ minWidth: 280 }} onChange={(e) => choose(p, Number(e.target.value), options)}>
              <MenuItem value={0}>Automatic: newest even version{automatic ? ` (${automatic.version_name})` : ' (none yet)'}</MenuItem>
              {options.map((r) => (
                <MenuItem key={r.id} value={r.id}>{r.version_name}{isEven(r.version_name) ? '' : ' (odd version)'}</MenuItem>
              ))}
            </TextField>
          )
        })}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
        A version chosen here stays on the website until you choose another, go back to automatic, or withdraw it.
      </Typography>
    </Paper>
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
