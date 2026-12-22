import React, { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';

/** False in a plain browser (`npm run dev` without Tauri), where there is no window to control. */
const inApp = '__TAURI_INTERNALS__' in window;
const isMac = /Mac/.test(navigator.userAgent);

/**
 * The window has no system title bar, so this is it: drag to move, double-click
 * to maximize. Only elements marked `data-tauri-drag-region` drag, so anything
 * interactive placed inside keeps working.
 */
const TitleBar: React.FC<{ left?: React.ReactNode; right?: React.ReactNode }> = ({ left, right }) => (
  <header
    data-tauri-drag-region
    className="h-(--titlebar-height) shrink-0 bg-card border-b border-border flex items-center gap-3 select-none"
    // macOS keeps its own buttons, drawn over the left end of this bar.
    style={{ paddingLeft: isMac && inApp ? 84 : 16 }}
  >
    <h1 data-tauri-drag-region className="m-0 text-base font-semibold text-foreground">
      IntelQuery
    </h1>
    {left}
    <div data-tauri-drag-region className="flex-1 self-stretch" />
    <div className="flex items-center gap-1 pr-2">{right}</div>
    {inApp && !isMac && <WindowControls />}
  </header>
);

const WindowControls: React.FC = () => {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {});
    void sync();
    const unlisten = win.onResized(sync);
    return () => {
      unlisten.then(stop => stop()).catch(() => {});
    };
  }, []);

  const button = 'w-11 flex items-center justify-center text-foreground transition-colors';
  return (
    <div className="flex self-stretch">
      <button className={`${button} hover:bg-accent`} aria-label="Minimize" onClick={() => void getCurrentWindow().minimize()}>
        <Minus className="w-4 h-4" />
      </button>
      <button
        className={`${button} hover:bg-accent`}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void getCurrentWindow().toggleMaximize()}
      >
        {maximized ? <Copy className="w-3.5 h-3.5 -scale-x-100" /> : <Square className="w-3.5 h-3.5" />}
      </button>
      <button
        className={`${button} hover:bg-destructive hover:text-destructive-foreground`}
        aria-label="Close"
        onClick={() => void getCurrentWindow().close()}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};

export default TitleBar;
