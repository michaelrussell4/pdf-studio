import { useEffect, useRef } from 'react';

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

function extensionFromMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/bmp') return 'bmp';
  if (mime === 'application/pdf') return 'pdf';
  return 'png';
}

/**
 * Listen for Ctrl+V / Cmd+V pasted files while the owning tool tab is active.
 */
export function usePasteFiles(
  enabled: boolean,
  onFiles: (files: File[]) => void,
  accept?: (file: File) => boolean,
): void {
  const onFilesRef = useRef(onFiles);
  const acceptRef = useRef(accept);

  useEffect(() => {
    onFilesRef.current = onFiles;
    acceptRef.current = accept;
  });

  useEffect(() => {
    if (!enabled) return;

    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableElement(document.activeElement)) return;
      const dt = event.clipboardData;
      if (!dt) return;

      const collected: File[] = [];
      if (dt.items && dt.items.length > 0) {
        for (const item of Array.from(dt.items)) {
          if (item.kind !== 'file') continue;
          const file = item.getAsFile();
          if (!file) continue;
          if (!file.name || file.name === 'image.png') {
            const ext = extensionFromMime(file.type);
            collected.push(
              new File([file], `pasted-${Date.now()}-${collected.length + 1}.${ext}`, {
                type: file.type || 'image/png',
              }),
            );
          } else {
            collected.push(file);
          }
        }
      } else if (dt.files && dt.files.length > 0) {
        collected.push(...Array.from(dt.files));
      }

      const filtered = acceptRef.current ? collected.filter(acceptRef.current) : collected;
      if (filtered.length === 0) return;

      event.preventDefault();
      onFilesRef.current(filtered);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [enabled]);
}
