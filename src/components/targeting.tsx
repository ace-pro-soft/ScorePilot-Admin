import { useEffect, useState } from 'react'
import {
  Checkbox, FormControlLabel, FormGroup, MenuItem, Paper, Stack, TextField, Typography,
} from '@mui/material'
import { post } from '../api'

/** Which devices a message or update notification goes to (backend notify.Target). */
export type Target = {
  online: boolean
  active_days: number
  platforms: string[]
  first_seen_from: string | null
  first_seen_to: string | null
  installed_from: string | null
  installed_to: string | null
}

export type Reach = { devices: number; online: number; accounts: number }

export const emptyTarget = (): Target => ({
  online: true, active_days: 0, platforms: [], first_seen_from: null, first_seen_to: null, installed_from: null, installed_to: null,
})

export const devicePlatforms: { id: string; label: string }[] = [
  { id: 'android', label: 'Android' },
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
  { id: 'linux', label: 'Linux' },
]

/** "YYYY-MM-DD" in the admin's time zone, for a date input. */
export const toDateInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** Local midnight of a date input, as an ISO timestamp (null when empty). */
export const fromDateInput = (v: string) => (v ? new Date(`${v}T00:00:00`).toISOString() : null)

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

/** One line describing a target, for lists. */
export function targetSummary(t: Partial<Target>) {
  const parts: string[] = []
  parts.push(t.online ? 'online now' : t.active_days ? `active in the last ${t.active_days} days` : 'all devices')
  if (t.platforms?.length) parts.push(t.platforms.join(', '))
  const range = (label: string, from?: string | null, to?: string | null) => {
    if (from && to) parts.push(`${label} ${day(from)} – before ${day(to)}`)
    else if (from) parts.push(`${label} on or after ${day(from)}`)
    else if (to) parts.push(`${label} before ${day(to)}`)
  }
  range('first seen', t.first_seen_from, t.first_seen_to)
  range('installed', t.installed_from, t.installed_to)
  return parts.join(' · ')
}

export const targetInvalid = (t: Target) =>
  (!!t.first_seen_from && !!t.first_seen_to && t.first_seen_from >= t.first_seen_to)
  || (!!t.installed_from && !!t.installed_to && t.installed_from >= t.installed_to)

/** Online now / active lately / everyone, platforms, and first-seen and install date ranges. */
export function TargetFields({ value, onChange }: { value: Target; onChange: (t: Target) => void }) {
  const set = (patch: Partial<Target>) => onChange({ ...value, ...patch })
  const who = value.online ? 'online' : value.active_days ? 'active' : 'all'
  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField select size="small" label="Devices" value={who} sx={{ minWidth: 220 }}
          onChange={(e) => {
            const v = e.target.value
            set({ online: v === 'online', active_days: v === 'active' ? (value.active_days || 7) : 0 })
          }}>
          <MenuItem value="online">Online now</MenuItem>
          <MenuItem value="active">Active lately</MenuItem>
          <MenuItem value="all">Every device</MenuItem>
        </TextField>
        {who === 'active' && (
          <TextField size="small" type="number" label="Seen in the last (days)" value={value.active_days}
            inputProps={{ min: 1, max: 3650 }} sx={{ width: 190 }}
            onChange={(e) => set({ active_days: Math.max(1, Math.min(3650, Number(e.target.value) || 1)) })} />
        )}
      </Stack>
      <FormGroup row>
        {devicePlatforms.map((p) => (
          <FormControlLabel key={p.id} label={p.label} control={
            <Checkbox size="small" checked={value.platforms.includes(p.id)}
              onChange={(e) => set({ platforms: e.target.checked ? [...value.platforms, p.id] : value.platforms.filter((x) => x !== p.id) })} />
          } />
        ))}
        <Typography variant="caption" color="text.secondary" sx={{ alignSelf: 'center' }}>none ticked: all platforms</Typography>
      </FormGroup>
      <DateRange label="First seen" from={value.first_seen_from} to={value.first_seen_to}
        onChange={(from, to) => set({ first_seen_from: from, first_seen_to: to })} />
      <DateRange label="Installed" from={value.installed_from} to={value.installed_to}
        onChange={(from, to) => set({ installed_from: from, installed_to: to })} />
    </Stack>
  )
}

function DateRange({ label, from, to, onChange }: {
  label: string; from: string | null; to: string | null; onChange: (from: string | null, to: string | null) => void
}) {
  const f = toDateInput(from)
  const t = toDateInput(to)
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField type="date" size="small" label={`${label} on or after`} value={f} InputLabelProps={{ shrink: true }}
        onChange={(e) => onChange(fromDateInput(e.target.value), to)} />
      <TextField type="date" size="small" label={`${label} before`} value={t} InputLabelProps={{ shrink: true }}
        error={!!f && !!t && f >= t} onChange={(e) => onChange(from, fromDateInput(e.target.value))} />
    </Stack>
  )
}

/** Counts the devices a target reaches as it changes (path: a preview endpoint). */
export function useReach(path: string | null, target: Target, invalid: boolean) {
  const [reach, setReach] = useState<Reach | null>(null)
  const [error, setError] = useState('')
  const key = JSON.stringify(target)
  useEffect(() => {
    if (!path || invalid) { setReach(null); return }
    let live = true
    const t = setTimeout(() => {
      post<Reach>(path, { target: JSON.parse(key) })
        .then((r) => { if (live) { setReach(r); setError('') } })
        .catch((e) => { if (live) { setReach(null); setError(e.message) } })
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [path, key, invalid])
  return { reach, error }
}

export function ReachBox({ reach, error, invalid, what }: { reach: Reach | null; error: string; invalid: boolean; what: string }) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5, bgcolor: 'action.hover' }}>
      {invalid && <Typography variant="body2" color="text.secondary">Fix the date range</Typography>}
      {!invalid && error && <Typography variant="body2" color="error">{error}</Typography>}
      {!invalid && !error && !reach && <Typography variant="body2" color="text.secondary">Counting…</Typography>}
      {!invalid && reach && (
        <Typography variant="body2">
          {what} <b>{reach.devices}</b> {reach.devices === 1 ? 'device' : 'devices'}
          {' '}(<b>{reach.online}</b> online now) · <b>{reach.accounts}</b> signed-in {reach.accounts === 1 ? 'account' : 'accounts'}
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        Devices online now get it within a minute. Others get it the next time they open the app, until it expires.
      </Typography>
    </Paper>
  )
}
