import { PACKAGE_STATUSES, type PackageStatus, type PackageSummary, type PackageWithdrawal } from '@poa/protocol'
import { useTable, type ColumnDef, type PaginationState, type SortingState } from '@tanstack/react-table'
import { CalendarRange, Eye, EyeOff, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { DataGrid, DataGridContainer, dataGridFeatures, type DataGridFeatures } from '@/components/reui/data-grid/data-grid'
import { DataGridColumnHeader } from '@/components/reui/data-grid/data-grid-column-header'
import { DataGridPagination } from '@/components/reui/data-grid/data-grid-pagination'
import { DataGridScrollArea } from '@/components/reui/data-grid/data-grid-scroll-area'
import { DataGridTable } from '@/components/reui/data-grid/data-grid-table'
import { DateSelector, type DateSelectorValue } from '@/components/reui/date-selector'
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from '@/components/reui/frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { navigate, href } from '@/hooks/use-route'
import { STATUS } from '@/lib/describe'
import { day, eth } from '@/lib/format'
import { nameOf, packageLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { StatusBadge, ToneBadge } from './status'

export type DateRange = { from?: number; to?: number; value?: DateSelectorValue }

/** Converts a DateSelector value to a registration window in Unix seconds. */
export function rangeOf(value: DateSelectorValue | undefined): DateRange {
  if (!value) return {}
  const sec = (date: Date) => Math.floor(date.getTime() / 1000)
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const endOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59)
  let start: Date | undefined
  let end: Date | undefined
  if (value.period === 'day' && value.startDate) {
    start = startOfDay(value.startDate)
    end = endOfDay(value.endDate ?? value.startDate)
  } else if (value.period === 'month' && value.year !== undefined && value.month !== undefined) {
    start = new Date(value.year, value.month, 1)
    end = new Date(value.year, value.month + 1, 0, 23, 59, 59)
  } else if (value.year !== undefined) {
    start = new Date(value.year, 0, 1)
    end = new Date(value.year, 11, 31, 23, 59, 59)
  }
  if (!start || !end) return { value }
  switch (value.operator) {
    case 'before':
      return { to: sec(start) - 1, value }
    case 'after':
      return { from: sec(end) + 1, value }
    default:
      return { from: sec(start), to: sec(end), value }
  }
}

function RouteDots({ row }: { row: PackageSummary }) {
  const total = Math.max(row.legsTotal, 1)
  const delivered = ['DELIVERED', 'VERIFIED', 'PENDING_VERIFICATION'].includes(row.status)
  const frozen = row.alerts.some((a) => a.kind === 'LEG_FROZEN')
  const dots = Array.from({ length: total + 1 }, (_, i) => i)
  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center" aria-hidden="true">
        {dots.map((i) => {
          const done = i < row.legsDone || delivered
          const current = i === row.legsDone && !delivered && row.status === 'IN_TRANSIT'
          return (
            <span key={i} className="flex items-center">
              <span
                className={cn(
                  'size-2.5 rounded-full border-2',
                  done ? (frozen && i === 0 ? 'border-destructive bg-destructive' : 'border-primary bg-primary') : current ? 'border-primary bg-background' : 'border-border bg-background',
                )}
              />
              {i < dots.length - 1 && <span className={cn('h-0.5 w-4', i < row.legsDone || delivered ? 'bg-primary/70' : 'bg-border')} />}
            </span>
          )
        })}
      </div>
      <span className="whitespace-nowrap text-xs text-muted-foreground tabular">
        {row.legsDone}/{row.legsTotal} {row.legsTotal === 1 ? 'leg' : 'legs'}
      </span>
    </div>
  )
}

export function PackagesTable({
  rows,
  loading,
  range,
  onRange,
  withdrawn,
  showWithdrawn,
  onShowWithdrawn,
}: {
  rows: PackageSummary[] | null
  loading: boolean
  range: DateRange
  onRange: (range: DateRange) => void
  /** Packages that the NGO withdrew (API). The page leaves them out of `rows` unless showWithdrawn. */
  withdrawn: ReadonlyMap<Hex, PackageWithdrawal>
  showWithdrawn: boolean
  onShowWithdrawn: (show: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<PackageStatus | 'ALL'>('ALL')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'registered', desc: true }])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [dateOpen, setDateOpen] = useState(false)
  const [draft, setDraft] = useState<DateSelectorValue | undefined>(range.value)

  const data = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (rows ?? []).filter((row) => {
      if (status !== 'ALL' && row.status !== status) return false
      if (!needle) return true
      const label = packageLabel(row.packageId)
      return [row.packageId, label.name, label.destination, nameOf(row.custodian)].some((text) => text.toLowerCase().includes(needle))
    })
  }, [rows, search, status])

  const columns = useMemo<ColumnDef<DataGridFeatures, PackageSummary>[]>(
    () => [
      {
        id: 'package',
        accessorFn: (row) => packageLabel(row.packageId).name,
        header: ({ column }) => <DataGridColumnHeader title="Package" column={column} />,
        cell: ({ row }) => {
          const label = packageLabel(row.original.packageId)
          return (
            <div className="min-w-0">
              <div className="font-medium">{label.name}</div>
              <div className="font-mono text-[11px] text-muted-foreground">{row.original.packageId.slice(0, 10)}…</div>
            </div>
          )
        },
        size: 130,
      },
      {
        id: 'destination',
        accessorFn: (row) => packageLabel(row.packageId).destination,
        header: ({ column }) => <DataGridColumnHeader title="Destination" column={column} />,
        cell: ({ row }) => {
          const label = packageLabel(row.original.packageId)
          return <span className={cn('truncate', !label.known && 'text-muted-foreground italic')}>{label.known ? label.destination : 'Test run · not labelled'}</span>
        },
        size: 190,
      },
      {
        id: 'route',
        accessorFn: (row) => row.legsDone,
        header: ({ column }) => <DataGridColumnHeader title="Route" column={column} />,
        cell: ({ row }) => <RouteDots row={row.original} />,
        size: 150,
      },
      {
        id: 'custodian',
        accessorFn: (row) => nameOf(row.custodian),
        header: ({ column }) => <DataGridColumnHeader title="Custodian" column={column} />,
        cell: ({ row }) => <span className="truncate">{nameOf(row.original.custodian)}</span>,
        size: 170,
      },
      {
        id: 'state',
        accessorFn: (row) => STATUS[row.status].label,
        header: ({ column }) => <DataGridColumnHeader title="State" column={column} />,
        cell: ({ row }) =>
          withdrawn.has(row.original.packageId) ? (
            <ToneBadge tone="neutral" icon="rejected">
              Withdrawn
            </ToneBadge>
          ) : (
            <StatusBadge status={row.original.status} alert={row.original.alerts.some((a) => a.severity !== 'info')} />
          ),
        size: 170,
      },
      {
        id: 'paid',
        accessorFn: (row) => Number(BigInt(row.paidWei) / 10n ** 12n),
        header: ({ column }) => <DataGridColumnHeader title="Paid · frozen" column={column} />,
        cell: ({ row }) => (
          <div className="font-mono text-xs tabular">
            <span>{eth(row.original.paidWei)}</span>
            {BigInt(row.original.frozenWei) > 0n && <span className="block text-money-frozen">{eth(row.original.frozenWei)} frozen</span>}
          </div>
        ),
        size: 140,
        meta: { headerClassName: 'text-right', cellClassName: 'text-right' },
      },
      {
        id: 'registered',
        accessorFn: (row) => row.registeredAtSec,
        header: ({ column }) => <DataGridColumnHeader title="Registered" column={column} />,
        cell: ({ row }) => <span className="text-muted-foreground tabular">{day(row.original.registeredAtSec)}</span>,
        size: 120,
      },
    ],
    [withdrawn],
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data,
    pageCount: Math.ceil(data.length / pagination.pageSize),
    getRowId: (row: PackageSummary) => row.packageId,
    state: { pagination, sorting },
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
  })

  const dateLabel = range.from || range.to ? `${range.from ? `from ${day(range.from)}` : ''}${range.from && range.to ? ' ' : ''}${range.to ? `to ${day(range.to)}` : ''}` : 'Any date'
  const filtered = status !== 'ALL' || search !== '' || range.from !== undefined || range.to !== undefined

  return (
    <Frame data-testid="packages">
      <FrameHeader className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <FrameTitle className="text-base">Packages</FrameTitle>
          <FrameDescription>Every package the NGO registered, from the warehouse to the beneficiary.</FrameDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input data-testid="package-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search id, destination" className="h-8 w-52 pl-8" />
          </div>
          <Select value={status} onValueChange={(value) => setStatus((value ?? 'ALL') as PackageStatus | 'ALL')}>
            <SelectTrigger data-testid="status-filter" size="sm" className="w-44">
              <SelectValue>{(value: string) => (value === 'ALL' ? 'State: all' : `State: ${STATUS[value as PackageStatus].label.toLowerCase()}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All states</SelectItem>
              {PACKAGE_STATUSES.map((value) => (
                <SelectItem key={value} value={value}>
                  {STATUS[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Popover open={dateOpen} onOpenChange={setDateOpen}>
            <PopoverTrigger render={<Button data-testid="date-filter" variant="outline" size="sm" className="gap-1.5" />}>
              <CalendarRange className="size-4" />
              Registered: {dateLabel}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto p-3">
              <DateSelector value={draft} onChange={setDraft} periodTypes={['day', 'month', 'year']} defaultFilterType="is" showTwoMonths={false} label="Registered" dayDateFormat="dd/MM/yyyy" inputHint="Try: 25/09/2026, 2026, Q3" />
              <div className="mt-3 flex justify-end gap-2 border-t pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDraft(undefined)
                    onRange({})
                    setDateOpen(false)
                  }}
                >
                  Clear
                </Button>
                <Button
                  size="sm"
                  data-testid="date-apply"
                  onClick={() => {
                    onRange(rangeOf(draft))
                    setDateOpen(false)
                  }}
                >
                  Apply
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          {withdrawn.size > 0 && (
            <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground" data-testid="show-withdrawn" onClick={() => onShowWithdrawn(!showWithdrawn)}>
              {showWithdrawn ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              {showWithdrawn ? 'Hide' : 'Show'} withdrawn ({withdrawn.size})
            </Button>
          )}
          {filtered && (
            <Button
              variant="ghost"
              size="sm"
              className="gap-1 text-muted-foreground"
              onClick={() => {
                setSearch('')
                setStatus('ALL')
                setDraft(undefined)
                onRange({})
              }}
            >
              <X className="size-3.5" /> Clear
            </Button>
          )}
        </div>
      </FrameHeader>
      <FramePanel className="p-0">
        <DataGrid
          table={table}
          recordCount={data.length}
          isLoading={loading && !rows}
          onRowClick={(row) => navigate(href.package(row.packageId))}
          emptyMessage={filtered ? 'No package matches these filters.' : 'The NGO has not registered any package yet.'}
          tableLayout={{ headerBackground: true, headerSticky: false, rowBorder: true, width: 'auto' }}
        >
          <div className="w-full">
            <DataGridContainer className="rounded-none border-0">
              <DataGridScrollArea>
                <DataGridTable />
              </DataGridScrollArea>
            </DataGridContainer>
            {data.length > pagination.pageSize && (
              <div className="border-t px-4 py-2.5">
                <DataGridPagination />
              </div>
            )}
          </div>
        </DataGrid>
      </FramePanel>
    </Frame>
  )
}
