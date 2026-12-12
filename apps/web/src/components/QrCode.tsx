import { useMemo } from "react";
import { encode } from "uqr";

export interface QrCodeProps {
  readonly value: string;
  readonly size?: number;
  readonly label?: string;
  readonly className?: string;
}

/**
 * Builds a single SVG `<path>` for the dark modules of a QR code, including a 3-module
 * quiet zone so phone/iPad cameras scan reliably in any theme.
 */
export function buildQrSvgPath(value: string): { readonly modules: number; readonly path: string } {
  const qr = encode(value, { ecc: "M", border: 3 });
  const cmds: string[] = [];
  for (let y = 0; y < qr.size; y++) {
    const row = qr.data[y]!;
    let x = 0;
    while (x < qr.size) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < qr.size && row[x]) x++;
      cmds.push(`M${start},${y}h${x - start}v1h-${x - start}z`);
    }
  }
  return { modules: qr.size, path: cmds.join("") };
}

/**
 * Pure SVG QR code with a 3-module white quiet zone so iPad/iPhone Camera scans
 * reliably in any Hayzen theme (dark, light, or custom).
 */
export function QrCode({ value, size = 176, label = "Pairing QR code", className }: QrCodeProps) {
  const { modules, path } = useMemo(() => buildQrSvgPath(value), [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${modules} ${modules}`}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={modules} height={modules} style={{ fill: "var(--qr-paper, #ffffff)" }} />
      <path d={path} fill="#111113" />
    </svg>
  );
}
