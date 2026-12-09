import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  type LucideIcon,
  Presentation,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { extOf } from '../lib/format';

interface Kind {
  exts: string[];
  color: string;
  Icon: LucideIcon;
}

const KINDS: Kind[] = [
  { exts: ['pdf'], color: '#e5484d', Icon: FileText },
  { exts: ['hwp', 'hwpx'], color: '#2f7bf5', Icon: FileText },
  { exts: ['doc', 'docx', 'rtf', 'odt'], color: '#2b579a', Icon: FileText },
  { exts: ['xls', 'xlsx', 'csv', 'ods', 'cell'], color: '#1e7a4c', Icon: FileSpreadsheet },
  { exts: ['ppt', 'pptx', 'key', 'odp', 'show'], color: '#d24726', Icon: Presentation },
  { exts: ['zip', '7z', 'rar', 'egg', 'alz', 'tar', 'gz'], color: '#a16207', Icon: FileArchive },
  { exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'svg', 'avif', 'tif', 'tiff'], color: '#0284c7', Icon: FileImage },
  { exts: ['mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v', 'wmv'], color: '#7c3aed', Icon: FileVideo },
  { exts: ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'], color: '#db2777', Icon: FileAudio },
  { exts: ['html', 'htm', 'js', 'ts', 'py', 'json', 'css', 'ipynb', 'java', 'c', 'cpp'], color: '#0f766e', Icon: FileCode },
  { exts: ['txt', 'md'], color: '#64748b', Icon: FileText },
];

export function FileBadge({ name, size = 44 }: { name: string; size?: number }) {
  const ext = extOf(name);
  const kind = KINDS.find((k) => k.exts.includes(ext));
  const Icon = kind?.Icon ?? File;
  const color = kind?.color ?? '#64748b';
  return (
    <span className="file-badge" style={{ width: size, height: size, '--c': color } as CSSProperties}>
      <Icon size={Math.round(size * 0.46)} strokeWidth={1.8} />
      {ext && ext.length <= 5 && <span className="file-badge-ext">{ext}</span>}
    </span>
  );
}
