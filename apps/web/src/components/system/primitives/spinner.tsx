import { cn } from '@/lib/utils';

import { LoaderCircle } from './icons';

const spinnerSizes = {
  sm: 'size-3',
  default: 'size-4',
  lg: 'size-6',
} as const;

interface SpinnerProps {
  size?: keyof typeof spinnerSizes;
  className?: string;
}

export const Spinner = ({ size = 'default', className }: SpinnerProps) => (
  <LoaderCircle
    className={cn('shrink-0 animate-spin', spinnerSizes[size], className)}
  />
);
