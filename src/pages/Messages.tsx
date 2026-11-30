import { useState } from 'react'
import {
  Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Paper, Stack, Table, TableBody,
  TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField, Tooltip, Typography,
} from '@mui/material'
import { get, post } from '../api'
import { useAuth } from '../auth'
import { EmptyRow, ErrorBox, Loading, PageHeader, useAction, useLoad, when } from '../components/common'
import { ReachBox, TargetFields, emptyTarget, targetInvalid, targetSummary, useReach, type Target } from '../components/targeting'

export type Counts = { devices: number; shown: number; opened: number; dismissed: number; waiting: number }
export type Broadcast = {
  id: number; kind: 'message' | 'update'; release_id?: number | null; title: string; body: string; url: string
  target: string; devices: number; expires_at?: string | null; cancelled_at?: string | null; created_by: string
  created_at: string; counts: Counts; version_name?: string; platform?: string
}

export const keepFor = [
  { hours: 1, label: '1 hour' }, { hours: 6, label: '6 hours' }, { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' }, { hours: 168, label: '7 days' }, { hours: 720, label: '30 days' },
]

const parseTarget = (s: string): Partial<Target> => { try { return JSON.parse(s) } catch { return {} } }

/** Messages to devices: shown in the app while it is open (docs/app-updates.md in the backend). */
export default function Messages() {
  const { can } = useAuth()
  const writable = can('content.write')
  const { run, busy } = useAction()
  const [page, setPage] = useState(0)
  const [kind, setKind] = useState('')
  const [open, setOpen] = useState(false)
  const { data, error, loading, reload } = useLoad(
    () => get<{ messages: Broadcast[]; total: number }>(`/messages?page=${page + 1}&per_page=25&kind=${kind}`), [page, kind])

  return (
    <>
      <PageHeader title="Messages" subtitle="Messages and update notifications sent to app installations"
        actions={writable && <Button variant="contained" onClick={() => setOpen(true)}>New message</Button>} />
      <TextField select size="small" label="Show" value={kind} onChange={(e) => { setPage(0); setKind(e.target.value) }} sx={{ mb: 2, minWidth: 200 }}
        SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
        <MenuItem value="">Everything</MenuItem>
        <MenuItem value="message">Messages</MenuItem>
        <MenuItem value="update">Update notifications</MenuItem>
      </TextField>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data ? <Loading /> : (
        <Paper>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Sent</TableCell><TableCell>Message</TableCell><TableCell>To</TableCell>
                  <TableCell align="right">Devices</TableCell><TableCell align="right">Shown</TableCell>
                  <TableCell align="right">Opened</TableCell><TableCell align="right">Waiting</TableCell>
                  {writable && <TableCell />}
                </TableRow>
              </TableHead>
              <TableBody>
                {data?.messages.length === 0 && <EmptyRow cols={writable ? 8 : 7} text="Nothing sent yet." />}
                {data?.messages.map((m) => {
                  const live = !m.cancelled_at && (!m.expires_at || new Date(m.expires_at) > new Date())
                  return (
                    <TableRow key={m.id} hover>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>
                        <Typography variant="body2">{when(m.created_at)}</Typography>
                        <Typography variant="caption" color="text.secondary">{m.created_by}</Typography>
                      </TableCell>
                      <TableCell sx={{ maxWidth: 380 }}>
                        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.25 }}>
                          {m.kind === 'update'
                            ? <Chip size="small" color="info" label={`update ${m.version_name ?? ''}`} />
                            : <Chip size="small" variant="outlined" label="message" />}
                          {m.cancelled_at && <Chip size="small" label="cancelled" />}
                          {!m.cancelled_at && !live && <Chip size="small" variant="outlined" label="expired" />}
                        </Stack>
                        <Typography fontWeight={600} variant="body2">{m.title}</Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-line' }}>{m.body}</Typography>
                        {m.url && <Typography variant="caption" color="text.secondary">{m.url}</Typography>}
                      </TableCell>
                      <TableCell sx={{ maxWidth: 240 }}>
                        <Typography variant="body2">{targetSummary(parseTarget(m.target))}</Typography>
                        {m.expires_at && <Typography variant="caption" color="text.secondary">until {when(m.expires_at)}</Typography>}
                      </TableCell>
                      <TableCell align="right">{m.counts.devices}</TableCell>
                      <TableCell align="right">{m.counts.shown}</TableCell>
                      <TableCell align="right"><Tooltip title={`${m.counts.dismissed} dismissed`}><span>{m.counts.opened}</span></Tooltip></TableCell>
                      <TableCell align="right">{m.counts.waiting}</TableCell>
                      {writable && (
                        <TableCell align="right">
                          {live && m.counts.waiting > 0 && (
                            <Button size="small" color="warning" disabled={busy}
                              onClick={() => run(() => post(`/messages/${m.id}/cancel`), 'Message cancelled').then((ok) => { if (ok) reload() })}>
                              Cancel
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination component="div" count={data?.total ?? 0} page={page} rowsPerPage={25} rowsPerPageOptions={[25]} onPageChange={(_, p) => setPage(p)} />
        </Paper>
      )}
      <MessageDialog open={open} onClose={() => setOpen(false)} onSent={reload} />
    </>
  )
}

/** Writes a message and chooses the devices it goes to. */
export function MessageDialog({ open, onClose, onSent, initial }: {
  open: boolean; onClose: () => void; onSent?: () => void; initial?: Partial<Target>
}) {
  const { run, busy } = useAction()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [url, setUrl] = useState('')
  const [hours, setHours] = useState(24)
  const [target, setTarget] = useState<Target>(emptyTarget())
  const [wasOpen, setWasOpen] = useState(false)
  if (open && !wasOpen) {
    setWasOpen(true)
    setTitle(''); setBody(''); setUrl(''); setHours(24)
    setTarget({ ...emptyTarget(), ...initial })
  }
  if (!open && wasOpen) setWasOpen(false)
  const invalid = targetInvalid(target)
  const { reach, error } = useReach(open ? '/messages/preview' : null, target, invalid)
  const urlBad = !!url && !/^https?:\/\//.test(url)
  const send = () => run(() => post('/messages', { title, body, url, target, expires_hours: hours }),
    `Sent to ${reach?.devices ?? 0} devices`).then((ok) => { if (ok) { onSent?.(); onClose() } })

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>New message</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField label="Title" value={title} onChange={(e) => setTitle(e.target.value)} inputProps={{ maxLength: 120 }} />
          <TextField label="Message" value={body} onChange={(e) => setBody(e.target.value)} multiline minRows={3} inputProps={{ maxLength: 1000 }} />
          <TextField label="Link (optional)" placeholder="https://xwillwin.com/..." value={url} onChange={(e) => setUrl(e.target.value)}
            error={urlBad} helperText={urlBad ? 'Start the link with https://' : 'Opened when the user taps the message'} />
          <Typography variant="subtitle2">Who gets it</Typography>
          <TargetFields value={target} onChange={setTarget} />
          <TextField select size="small" label="Deliver until" value={hours} onChange={(e) => setHours(Number(e.target.value))} sx={{ maxWidth: 220 }}
            helperText="Devices that don't open the app in time never see it">
            {keepFor.map((k) => <MenuItem key={k.hours} value={k.hours}>{k.label}</MenuItem>)}
          </TextField>
          <ReachBox reach={reach} error={error} invalid={invalid} what="Goes to" />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy || invalid || urlBad || (!title.trim() && !body.trim()) || !reach?.devices} onClick={send}>
          Send{reach ? ` to ${reach.devices}` : ''}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
