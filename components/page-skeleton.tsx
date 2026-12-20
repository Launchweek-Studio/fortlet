// Grey placeholder blocks shown while a page's data is being read.
export function PageSkeleton({ title, chat = false }: { title?: string; chat?: boolean }) {
  const block = "animate-pulse rounded-xl bg-muted";
  return (
    <div className="h-full overflow-hidden" aria-busy="true" aria-label={`Loading ${title ?? "conversation"}`}>
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8 pl-14 md:pl-4">
        {title && <h1 className="text-2xl font-semibold">{title}</h1>}
        {chat ? (
          <>
            <div className={`${block} ml-auto h-10 w-2/3`} />
            <div className={`${block} h-24 w-full`} />
            <div className={`${block} h-4 w-5/6`} />
            <div className={`${block} h-4 w-2/3`} />
          </>
        ) : (
          <>
            <div className={`${block} h-24`} />
            <div className={`${block} h-24`} />
            <div className={`${block} h-40`} />
          </>
        )}
      </div>
    </div>
  );
}
