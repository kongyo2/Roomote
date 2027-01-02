import Link from 'next/link';

/**
 * Leads back to the manual setup checklist, which no session or redirect does.
 */
export function ManualSetupNotice() {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b-2 border-card bg-background px-4 py-2 text-sm"
    >
      <span>Setup is not finished.</span>
      <Link href="/setup" className="font-semibold underline">
        Open checklist
      </Link>
    </div>
  );
}
