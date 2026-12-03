import { useRef, useState } from 'react'
import {
  Alert, Button, Chip, Grid, Paper, Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from '@mui/material'
import UploadIcon from '@mui/icons-material/UploadFile'
import { get, patch, post } from '../api'
import { useAuth } from '../auth'
import { ErrorBox, Loading, Mono, PageHeader, short, useAction, useLoad } from '../components/common'

type Plan = { id: string; name: string; duration_days: number; price_usd_cents: number; active: boolean; sort: number }
type MethodRow = {
  method: { id: string; chain: string; asset: string; network: string; contract?: string; decimals: number; confirmations: number; enabled: boolean; sort: number }
  chain_name: string; addresses: number; offered: boolean; dev_placeholder: boolean
}
type PoolWallet = { wallet: number; active: boolean; addresses: Record<string, string>; invoices: number; paid: number; open: number }
type ImportResult = { added: number; existing: number; wallets: number }

// Address columns: the six EVM networks share one address per wallet.
const WALLET_COLUMNS = [
  { chain: 'ethereum', label: 'EVM (Ethereum, BNB, Polygon, Arbitrum, OP, Base)' },
  { chain: 'tron', label: 'Tron' },
  { chain: 'solana', label: 'Solana' },
  { chain: 'bitcoin', label: 'Bitcoin' },
]

function PlanRow({ plan, writable, onSaved }: { plan: Plan; writable: boolean; onSaved: () => void }) {
  const { run, busy } = useAction()
  const [price, setPrice] = useState((plan.price_usd_cents / 100).toFixed(2))
  const [name, setName] = useState(plan.name)
  const [days, setDays] = useState(String(plan.duration_days))
  const dirty = price !== (plan.price_usd_cents / 100).toFixed(2) || name !== plan.name || days !== String(plan.duration_days)
  return (
    <TableRow>
      <TableCell><Mono>{plan.id}</Mono></TableCell>
      <TableCell><TextField size="small" value={name} onChange={(e) => setName(e.target.value)} disabled={!writable} /></TableCell>
      <TableCell><TextField size="small" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} disabled={!writable} sx={{ width: 90 }} /></TableCell>
      <TableCell><TextField size="small" value={price} onChange={(e) => setPrice(e.target.value)} disabled={!writable} sx={{ width: 110 }} InputProps={{ startAdornment: '$' }} /></TableCell>
      <TableCell>
        <Switch checked={plan.active} disabled={!writable || busy}
          onChange={(e) => run(() => patch(`/billing/plans/${plan.id}`, { active: e.target.checked }), e.target.checked ? 'Plan on sale' : 'Plan withdrawn').then((ok) => ok && onSaved())} />
      </TableCell>
      <TableCell align="right">
        {writable && (
          <Button size="small" variant="contained" disabled={!dirty || busy}
            onClick={() => run(() => patch(`/billing/plans/${plan.id}`, {
              name, duration_days: Number(days), price_usd_cents: Math.round(Number(price) * 100),
            }), 'Plan saved').then((ok) => ok && onSaved())}>
            Save
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}

function MethodLine({ row, writable, onSaved }: { row: MethodRow; writable: boolean; onSaved: () => void }) {
  const { run, busy } = useAction()
  const m = row.method
  const [conf, setConf] = useState(String(m.confirmations))
  return (
    <TableRow sx={{ opacity: row.offered ? 1 : 0.6 }}>
      <TableCell><b>{m.asset}</b></TableCell>
      <TableCell>{m.network}</TableCell>
      <TableCell>
        {row.addresses > 0 ? `${row.addresses} wallets` : <Typography variant="caption" color="text.secondary">no addresses</Typography>}
        {row.dev_placeholder && <Chip size="small" label="dev" sx={{ ml: 1 }} />}
      </TableCell>
      <TableCell>
        <Stack direction="row" spacing={1} alignItems="center">
          <TextField size="small" value={conf} onChange={(e) => setConf(e.target.value.replace(/\D/g, ''))} disabled={!writable} sx={{ width: 80 }} />
          {writable && conf !== String(m.confirmations) && (
            <Button size="small" disabled={busy} onClick={() => run(() => patch(`/billing/methods/${m.id}`, { confirmations: Number(conf) }), 'Confirmations saved').then((ok) => ok && onSaved())}>Save</Button>
          )}
        </Stack>
      </TableCell>
      <TableCell>
        <Switch checked={m.enabled} disabled={!writable || busy}
          onChange={(e) => run(() => patch(`/billing/methods/${m.id}`, { enabled: e.target.checked }), `${m.asset} on ${m.network} ${e.target.checked ? 'enabled' : 'disabled'}`).then((ok) => ok && onSaved())} />
      </TableCell>
      <TableCell>{row.offered ? <Chip size="small" color="success" label="offered" /> : <Chip size="small" label="hidden" />}</TableCell>
    </TableRow>
  )
}

function Wallets({ writable, onChanged }: { writable: boolean; onChanged: () => void }) {
  const { run, busy } = useAction()
  const wallets = useLoad(() => get<{ wallets: PoolWallet[] }>('/billing/wallets'))
  const file = useRef<HTMLInputElement>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const list = wallets.data?.wallets ?? []
  const active = list.filter((w) => w.active).length

  const upload = async (f: File) => {
    const csv = await f.text()
    const ok = await run(async () => setResult(await post<ImportResult>('/billing/wallets/import', { csv })), 'Addresses imported')
    if (ok) {
      wallets.reload()
      onChanged()
    }
  }

  return (
    <>
      <Grid container spacing={2} alignItems="center" sx={{ mt: 3, mb: 1 }}>
        <Grid item xs>
          <Typography variant="h6">Receiving wallets</Typography>
          <Typography variant="body2" color="text.secondary">
            Each invoice gets the address of a random active wallet on its network, preferring one no other open invoice uses.
            Only addresses are stored here; the seed phrases stay in the offline Excel file.
          </Typography>
        </Grid>
        {writable && (
          <Grid item>
            <input ref={file} type="file" accept=".csv,text/csv" hidden
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
            <Button variant="outlined" startIcon={<UploadIcon />} disabled={busy} onClick={() => file.current?.click()}>Import addresses CSV</Button>
          </Grid>
        )}
      </Grid>
      {result && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setResult(null)}>
          {result.wallets} wallets in the file: {result.added} addresses added, {result.existing} already there.
        </Alert>
      )}
      {wallets.error && <ErrorBox error={wallets.error} onRetry={wallets.reload} />}
      {wallets.data && list.length === 0 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          No wallets yet. Generate them with <Mono>tools/wallets</Mono> (seed phrases + addresses in an Excel file to keep offline),
          then import the <Mono>xwillwin-addresses-*.csv</Mono> written next to it.
        </Alert>
      )}
      {list.length > 0 && (
        <Paper>
          <Typography variant="body2" color="text.secondary" sx={{ px: 2, pt: 1.5 }}>
            {active} of {list.length} wallets active
          </Typography>
          <TableContainer sx={{ maxHeight: 480 }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>Wallet</TableCell>
                  {WALLET_COLUMNS.map((c) => <TableCell key={c.chain}>{c.label}</TableCell>)}
                  <TableCell align="right">Invoices</TableCell>
                  <TableCell align="right">Paid</TableCell>
                  <TableCell>Active</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.map((w) => (
                  <TableRow key={`${w.wallet}-${w.active}`} sx={{ opacity: w.active ? 1 : 0.55 }}>
                    <TableCell><b>{w.wallet}</b></TableCell>
                    {WALLET_COLUMNS.map((c) => (
                      <TableCell key={c.chain} title={w.addresses[c.chain]}>
                        {w.addresses[c.chain] ? <Mono>{short(w.addresses[c.chain], 8)}</Mono> : '–'}
                      </TableCell>
                    ))}
                    <TableCell align="right">{w.invoices}{w.open > 0 && <Typography component="span" variant="caption" color="text.secondary"> ({w.open} open)</Typography>}</TableCell>
                    <TableCell align="right">{w.paid}</TableCell>
                    <TableCell>
                      <Switch size="small" checked={w.active} disabled={!writable || busy}
                        onChange={(e) => run(() => patch(`/billing/wallets/${w.wallet}`, { active: e.target.checked }),
                          `Wallet ${w.wallet} ${e.target.checked ? 'active' : 'switched off'}`).then((ok) => { if (ok) { wallets.reload(); onChanged() } })} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>
      )}
    </>
  )
}

export default function Catalogue() {
  const { can } = useAuth()
  const writable = can('catalog.write')
  const plans = useLoad(() => get<{ plans: Plan[] }>('/billing/plans'))
  const methods = useLoad(() => get<{ methods: MethodRow[] }>('/billing/methods'))
  if ((plans.loading && !plans.data) || (methods.loading && !methods.data)) return <Loading />
  const missing = (methods.data?.methods ?? []).filter((m) => !m.addresses).length

  return (
    <>
      <PageHeader title="Plans & payment methods" />
      {plans.error && <ErrorBox error={plans.error} onRetry={plans.reload} />}
      <Typography variant="h6" sx={{ mb: 1 }}>Plans</Typography>
      <Paper sx={{ mb: 3 }}>
        <TableContainer>
          <Table size="small">
            <TableHead><TableRow><TableCell>Id</TableCell><TableCell>Name</TableCell><TableCell>Days</TableCell><TableCell>Price</TableCell><TableCell>On sale</TableCell><TableCell /></TableRow></TableHead>
            <TableBody>
              {plans.data?.plans.map((p) => <PlanRow key={`${p.id}-${p.price_usd_cents}-${p.name}-${p.duration_days}`} plan={p} writable={writable} onSaved={plans.reload} />)}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
      <Grid container spacing={2} alignItems="center" sx={{ mb: 1 }}>
        <Grid item xs><Typography variant="h6">Payment methods</Typography></Grid>
      </Grid>
      {missing > 0 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {missing} method(s) have no receiving addresses. Import the wallet addresses under Receiving wallets.
        </Alert>
      )}
      {methods.error && <ErrorBox error={methods.error} onRetry={methods.reload} />}
      <Paper>
        <TableContainer>
          <Table size="small">
            <TableHead><TableRow><TableCell>Token</TableCell><TableCell>Network</TableCell><TableCell>Receiving addresses</TableCell><TableCell>Confirmations</TableCell><TableCell>Enabled</TableCell><TableCell>Checkout</TableCell></TableRow></TableHead>
            <TableBody>
              {methods.data?.methods.map((m) => <MethodLine key={`${m.method.id}-${m.method.confirmations}-${m.method.enabled}`} row={m} writable={writable} onSaved={methods.reload} />)}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
      <Wallets writable={writable} onChanged={methods.reload} />
    </>
  )
}
