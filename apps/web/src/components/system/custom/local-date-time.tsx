'use client';

import { useEffect, useState } from 'react';

interface LocalDateTimeProps {
  date: Date;
  dateStyle?: Intl.DateTimeFormatOptions['dateStyle'];
  timeStyle?: Intl.DateTimeFormatOptions['timeStyle'];
  className?: string;
}

export function LocalDateTime({
  date,
  dateStyle = 'medium',
  timeStyle = 'short',
  className,
}: LocalDateTimeProps) {
  const timestamp = date.getTime();
  const [formatted, setFormatted] = useState<string | null>(null);
  useEffect(() => {
    setFormatted(
      new Date(timestamp).toLocaleString(undefined, { dateStyle, timeStyle }),
    );
  }, [timestamp, dateStyle, timeStyle]);

  return (
    <time dateTime={date.toISOString()} className={className}>
      {formatted}
    </time>
  );
}
