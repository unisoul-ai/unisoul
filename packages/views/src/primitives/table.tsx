import type { JSX, ReactNode } from 'react';

export interface TableColumn<Row> {
  /** Unique within the table. */
  key: string;
  header: ReactNode;
  /** What the cell shows. */
  cell: (row: Row) => ReactNode;
  /** `end` lines numbers up. Default `start`. */
  align?: 'start' | 'end';
  /** Makes this column's cells the row headers. Set it on one column. */
  rowHeader?: boolean;
}

export interface TableProps<Row> {
  /** Names the table. Required, so a screen reader can say what it is. */
  caption: string;
  /** Hides the caption on screen and keeps it for screen readers. */
  captionHidden?: boolean;
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Shown in place of the rows when there are none. Default `Nothing to show`. */
  empty?: ReactNode;
}

/** A read-only data table. It scrolls sideways when it does not fit. */
export function Table<Row>(props: TableProps<Row>): JSX.Element {
  const { caption, captionHidden = false, columns, rows, rowKey, empty } = props;
  return (
    // A scrolling region must be reachable by keyboard, so it takes focus.
    <div className="usb-table-scroll" role="group" aria-label={caption} tabIndex={0}>
      <table className="usb-table">
        <caption className={captionHidden ? 'usb-vh' : undefined}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" data-align={column.align}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="usb-table-empty" colSpan={Math.max(columns.length, 1)}>
                {empty ?? 'Nothing to show'}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) =>
                  column.rowHeader ? (
                    <th key={column.key} scope="row" data-align={column.align}>
                      {column.cell(row)}
                    </th>
                  ) : (
                    <td key={column.key} data-align={column.align}>
                      {column.cell(row)}
                    </td>
                  ),
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
