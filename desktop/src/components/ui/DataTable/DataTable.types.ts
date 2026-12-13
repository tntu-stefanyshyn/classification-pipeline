import type { RowData } from '@tanstack/react-table';
import type { DataTableColumnDef } from './DataTable.features';

export type DataTableLabels = {
  page: string;
  of: string;
  rowsPerPage: string;
  previous: string;
  next: string;
};

export type DataTableProps<TData extends RowData> = {
  data: TData[];
  columns: DataTableColumnDef<TData>[];
  pageSize?: number;
  pageSizeOptions?: number[];
  emptyMessage?: string;
  labels?: Partial<DataTableLabels>;
  className?: string;
  getRowId?: (row: TData, index: number) => string;
  onRowClick?: (row: TData) => void;
};
