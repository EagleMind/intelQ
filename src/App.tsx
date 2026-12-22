import React, { useEffect, useState } from 'react';
import { ChevronDown, CloudUpload, Database, Unplug } from 'lucide-react';
import TitleBar from './components/TitleBar';
import DataExplorer from './components/DataExplorer';
import NLQInterface from './components/NLQInterface';
import ConnectionsManager from './components/ConnectionsManager';
import SyncSettings from './components/SyncSettings';
import SetupGuide from './components/SetupGuide';
import AnnotationPanel from './components/annotations/AnnotationPanel';
import { sync } from './services/sync';
import { DbProvider, useDb } from './store/DbContext';
import { AiSettingsProvider, useAiSettings } from './store/AiSettingsContext';
import { AnnotationProvider } from './store/AnnotationContext';
import { SavedQuestionsProvider } from './store/SavedQuestionsContext';
import { ThemeProvider } from '@/components/theme-provider';
import { ThemeToggle } from '@/components/theme-toggle';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import './index.css';

const Workspace: React.FC<{ onOpenConnections: () => void }> = ({ onOpenConnections }) => (
  <div className="h-full flex">
    <div className="w-[240px] shrink-0 border-r border-border">
      <DataExplorer />
    </div>
    <div className="flex-1 min-w-0">
      <NLQInterface onOpenConnections={onOpenConnections} />
    </div>
  </div>
);

/** Which database is connected, and the two things you can do about it. */
const ConnectionMenu: React.FC<{ onManage: () => void }> = ({ onManage }) => {
  const { status, disconnect } = useDb();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="btn btn-ghost btn-sm">
        <span className={`w-2 h-2 rounded-full shrink-0 ${status.connected ? 'bg-success' : 'bg-destructive'}`} />
        <span className="truncate max-w-[260px]">
          {status.connected ? status.connectionName ?? 'Connected' : 'Not connected'}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={onManage}>
          <Database />
          Manage connections
        </DropdownMenuItem>
        {status.connected && (
          <DropdownMenuItem onSelect={() => void disconnect()}>
            <Unplug />
            Disconnect
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const ONBOARDING_DONE_KEY = 'onboarding_done';

const Shell: React.FC = () => {
  const { statusMessage, isLoading, initializing } = useDb();
  const { loaded: aiLoaded } = useAiSettings();
  const [showConnectionsManager, setShowConnectionsManager] = useState(false);
  const [showSync, setShowSync] = useState(false);

  // The workspace is shown only after the user has explicitly finished the
  // setup guide (persisted), so completing a single step never skips the rest.
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [onboardingLoaded, setOnboardingLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setOnboardingDone((await sync.getSetting(ONBOARDING_DONE_KEY)) === 'true');
      } catch {
        // ignore — treat as not onboarded
      } finally {
        setOnboardingLoaded(true);
      }
    })();
  }, []);

  const completeOnboarding = () => {
    setOnboardingDone(true);
    sync.setSetting(ONBOARDING_DONE_KEY, 'true').catch(() => {
      // best-effort persistence
    });
  };

  const booting = initializing || !aiLoaded || !onboardingLoaded;
  // Show workspace only after the user has explicitly finished onboarding
  const showWorkspace = onboardingDone;

  return (
    <div className="h-screen flex flex-col bg-background">
      <TitleBar
        left={showWorkspace && <ConnectionMenu onManage={() => setShowConnectionsManager(true)} />}
        right={
          <>
            {showWorkspace && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setShowSync(true)}
                title="Back up your connections and saved questions"
              >
                <CloudUpload className="w-4 h-4" />
                Sync
              </button>
            )}
            <ThemeToggle />
          </>
        }
      />

      <main className="flex-1 min-h-0 bg-background overflow-hidden">
        {booting ? (
          <div className="h-full flex items-center justify-center">
            <div className="spinner"></div>
          </div>
        ) : showWorkspace ? (
          <Workspace onOpenConnections={() => setShowConnectionsManager(true)} />
        ) : (
          <SetupGuide
            onOpenConnections={() => setShowConnectionsManager(true)}
            onEnter={completeOnboarding}
          />
        )}
      </main>

      <footer className="shrink-0 h-7 bg-card border-t border-border px-4 flex items-center gap-2" role="status">
        {isLoading && <div className="spinner w-3 h-3"></div>}
        <span className="text-xs text-muted-foreground truncate">{statusMessage}</span>
      </footer>

      {showConnectionsManager && (
        <div className="modal-overlay" onClick={() => setShowConnectionsManager(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Saved Connections</h3>
              <button
                className="modal-close"
                onClick={() => setShowConnectionsManager(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <ConnectionsManager onClose={() => setShowConnectionsManager(false)} />
            </div>
          </div>
        </div>
      )}

      <AnnotationPanel />

      {showSync && (
        <div className="modal-overlay" onClick={() => setShowSync(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Sync & Backup</h3>
              <button className="modal-close" onClick={() => setShowSync(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <SyncSettings onClose={() => setShowSync(false)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const App: React.FC = () => (
  <ThemeProvider defaultTheme="system" storageKey="intelquery-theme">
    <DbProvider>
      <AiSettingsProvider>
        <AnnotationProvider>
          <SavedQuestionsProvider>
            <Shell />
          </SavedQuestionsProvider>
        </AnnotationProvider>
      </AiSettingsProvider>
    </DbProvider>
  </ThemeProvider>
);

export default App;
