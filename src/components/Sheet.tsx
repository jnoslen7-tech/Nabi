import type { ReactNode } from 'react';

/** A framed sheet of paper over the page. The frame stays put while the content scrolls. */
export function Sheet({ className = '', children, onClose }: { className?: string; children: ReactNode; onClose?: () => void }) {
  return (
    <div className={`overlay ${className}`} onClick={onClose}>
      <div className="sheet frame" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}
