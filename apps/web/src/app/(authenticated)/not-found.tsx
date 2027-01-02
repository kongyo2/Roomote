export default function NotFound() {
  return (
    <div className="flex min-h-0 w-full flex-1 items-center justify-center p-6">
      <div className="relative aspect-[1440/928] w-110 max-w-full">
        <div className="absolute inset-0 bg-[url(/elements/not-found-sand.png)] bg-contain bg-center bg-no-repeat dark:bg-[url(/elements/not-found-graphite.png)] dark:drop-shadow-[0_0_1px_var(--input)]" />
        {/* The panel sits below the middle of the picture. */}
        <div className="absolute inset-x-0 top-[55%] -translate-y-1/2 text-center text-[72px] leading-none font-bold tracking-tighter text-foreground">
          404
        </div>
      </div>
    </div>
  );
}
