import { cn } from "@/lib/utils";

/** The Hayzen mark (a folder with a serif H), the same path as apps/web/src/components/HayzenMark.tsx. */
export function HayzenMark({ className }: { className?: string }) {
  return (
    <svg viewBox="5 9 54.6 46" aria-hidden className={cn("flex-none", className)}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M13.6 10H24.8C26.2 10 27.5 10.7 28.3 11.8L30.4 14.4H50.8C53.1 14.4 55 16.3 55 18.6V21H55.4C57.6 21 59.2 22.9 58.8 25.1L54.1 50.8C53.7 52.7 52.1 54 50.1 54H13.9C11.9 54 10.3 52.7 9.9 50.8L5.7 28.2C5.3 26.1 6.9 24.4 9.1 24.4H9.6V14C9.6 11.8 11.4 10 13.6 10ZM13.2 18.8C13.2 18.1 13.8 17.6 14.5 17.6H50.3C51 17.6 51.6 18.1 51.6 18.8V21H34.4C33.3 21 32.3 21.5 31.6 22.3L30.6 23.3C29.9 24 28.9 24.4 27.9 24.4H13.2V18.8ZM18.7 29.1C18.6 28.5 19.1 28 19.7 28H28.3C28.9 28 29.4 28.5 29.4 29.1V29.8C29.4 30.3 29 30.7 28.4 30.8C27.3 31 26.9 31.6 27 32.8L27.4 37.3H36.6L37 32.8C37.1 31.6 36.7 31 35.6 30.8C35 30.7 34.6 30.3 34.6 29.8V29.1C34.6 28.5 35.1 28 35.7 28H44.3C44.9 28 45.4 28.5 45.3 29.1L45.2 29.8C45.1 30.3 44.7 30.7 44.1 30.8C43 31 42.5 31.6 42.4 32.8L40.9 45.3C40.8 46.4 41.2 47 42.2 47.2C42.7 47.3 43.1 47.7 43 48.2L42.9 48.9C42.8 49.4 42.4 49.8 41.8 49.8H34.2C33.6 49.8 33.2 49.4 33.2 48.8V48.1C33.2 47.6 33.6 47.2 34.2 47.1C35.2 46.9 35.6 46.3 35.7 45.2L36.2 40.5H27.8L28.3 45.2C28.4 46.3 28.8 46.9 29.8 47.1C30.4 47.2 30.8 47.6 30.8 48.1V48.8C30.8 49.4 30.4 49.8 29.8 49.8H22.2C21.6 49.8 21.2 49.4 21.1 48.9L21 48.2C20.9 47.7 21.3 47.3 21.8 47.2C22.8 47 23.2 46.4 23.1 45.3L21.6 32.8C21.5 31.6 21 31 19.9 30.8C19.3 30.7 18.9 30.3 18.8 29.8L18.7 29.1Z"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <HayzenMark className="h-[22px] w-auto" />
      <span className="font-display text-[22px] font-bold leading-none">Hayzen</span>
    </span>
  );
}
