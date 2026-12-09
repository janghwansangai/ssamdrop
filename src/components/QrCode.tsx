import { useMemo } from 'react';
import { encode } from 'uqr';

/** 휴대폰 카메라로 찍는 QR 코드 (그림 파일 없이 바로 그림) */
export function QrCode({ text, label, className }: { text: string; label: string; className?: string }) {
  const { n, d } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 2 });
    let path = '';
    qr.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) path += `M${x} ${y}h1v1h-1z`;
      });
    });
    return { n: qr.size, d: path };
  }, [text]);

  return (
    <svg className={className} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#111" />
    </svg>
  );
}
