import { useEffect, useState } from "react";
import { ArrowDown, Download } from "lucide-react";
import { PLATFORM_NAME, detectPlatform, useLatestRelease, type Platform } from "@/lib/release";

function OsIcon({ platform }: { platform: Platform }) {
  if (platform === "mac")
    return (
      <svg viewBox="0 0 24 24" className="size-4" aria-hidden fill="currentColor">
        <path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.3 1.2 9.7.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.1-1.2 2.9-2.4.9-1.3 1.3-2.6 1.3-2.7 0 0-2.5-1-2.5-3.9ZM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1.1.1 2.1-.6 2.8-1.4Z" />
      </svg>
    );
  if (platform === "linux")
    return (
      <svg viewBox="0 0 24 24" className="size-4" aria-hidden fill="currentColor">
        <path d="M12 2c-2.2 0-3.4 1.9-3.4 4.4 0 1.2.3 2.1-.6 3.4C6.8 11.5 5 14 5.6 16.6c-.9.4-1.8 1.1-1.4 2.1.4 1 1.6.8 2.6 1.4 1 .6 2.4 1.4 3.4.6.6-.5 1-.6 1.8-.6s1.2.1 1.8.6c1 .8 2.4 0 3.4-.6 1-.6 2.2-.4 2.6-1.4.4-1-.5-1.7-1.4-2.1.6-2.6-1.2-5.1-2.4-6.8-.9-1.3-.6-2.2-.6-3.4C15.4 3.9 14.2 2 12 2Z" />
      </svg>
    );
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden fill="currentColor">
      <path d="M3 5.1 10.4 4v7.2H3V5.1Zm8.3-1.2L21 2.5v8.7h-9.7V3.9ZM3 12.8h7.4V20L3 18.9v-6.1Zm8.3 0H21v8.7l-9.7-1.4v-7.3Z" />
    </svg>
  );
}

/**
 * Primary CTA. Picks the visitor's OS and links straight to the matching asset of the latest
 * GitHub release. Until a release with installers exists it says so and scrolls to the
 * build-from-source instructions instead of linking to a page that 404s.
 */
export function DownloadButton({ className = "" }: { className?: string }) {
  const [platform, setPlatform] = useState<Platform>("windows");
  const release = useLatestRelease();
  useEffect(() => setPlatform(detectPlatform()), []);

  if (release.status === "ready") {
    const asset =
      release.release.assets.find((a) => a.platform === platform) ?? release.release.assets[0]!;
    return (
      <a href={asset.url} className={`btn-primary ${className}`}>
        <OsIcon platform={asset.platform} />
        Download for {PLATFORM_NAME[asset.platform]}
        <span className="font-mono text-xs text-black/50">{release.release.tag}</span>
      </a>
    );
  }

  return (
    <a href="#download" className={`btn-primary ${className}`}>
      {release.status === "loading" ? (
        <Download className="size-4" aria-hidden />
      ) : (
        <OsIcon platform={platform} />
      )}
      Get Hayzen for {PLATFORM_NAME[platform]}
      <ArrowDown className="size-4 opacity-60" aria-hidden />
    </a>
  );
}

export { OsIcon };
