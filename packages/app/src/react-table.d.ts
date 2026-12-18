import '@tanstack/react-table';

declare module '@tanstack/react-table' {
  // Shape of the `meta` the app's tables put on column definitions.
  interface ColumnMeta<TData extends RowData, TValue> {
    column?: string;
    className?: string;
    jsColumnType?: unknown;
  }
}
