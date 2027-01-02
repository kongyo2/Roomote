import { forwardRef } from 'react';
import type { LucideProps } from 'lucide-react';

export const RoomoteR = forwardRef<SVGSVGElement, LucideProps>(
  ({ color = 'currentColor', size = 24, className, ...props }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      color={color}
      className={className}
      {...props}
      fill="currentColor"
      stroke="none"
    >
      <path
        d="M11.75 3.3A1.3 1.3 0 0 1 13.05 2H23A7 7 0 0 1 30 9V18.95A1.3 1.3 0 0 1 28.7 20.25H24.8A1.3 1.3 0 0 1 23.5 18.95V14.363A5.863 5.863 0 0 0 17.637 8.5H13.05A1.3 1.3 0 0 1 11.75 7.2Z M20.25 28.7A1.3 1.3 0 0 1 18.95 30H9A7 7 0 0 1 2 23V13.05A1.3 1.3 0 0 1 3.3 11.75H7.2A1.3 1.3 0 0 1 8.5 13.05V17.637A5.863 5.863 0 0 0 14.363 23.5H18.95A1.3 1.3 0 0 1 20.25 24.8Z M11.25 16A4.75 4.75 0 1 1 20.75 16A4.75 4.75 0 1 1 11.25 16Z"
        fill="currentColor"
      />
    </svg>
  ),
);

RoomoteR.displayName = 'RoomoteR';
