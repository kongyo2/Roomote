import { getTableColumns, type Table } from 'drizzle-orm';

export function createRowMapper<T extends Record<string, unknown>>(
  table: Table,
): (row: Record<string, unknown>) => T {
  const columns = getTableColumns(table);

  const dbColToProperty = new Map(
    Object.entries(columns).map(([prop, col]) => [col.name, prop]),
  );

  const timestampCols = new Set(
    Object.values(columns)
      .filter((col) => col.dataType === 'date')
      .map((col) => col.name),
  );

  return (row: Record<string, unknown>): T => {
    const mapped: Record<string, unknown> = {};

    for (const [dbCol, value] of Object.entries(row)) {
      let coerced = value;

      if (timestampCols.has(dbCol) && typeof value === 'string') {
        const utcStr =
          value.includes('+') || value.includes('Z') ? value : `${value}Z`;

        coerced = new Date(utcStr);
      }

      mapped[dbColToProperty.get(dbCol) ?? dbCol] = coerced;
    }

    return mapped as T;
  };
}
