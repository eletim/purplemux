import type { TCliState } from '@/types/timeline';

export type TConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'session-ended';

export type TDisconnectReason = 'max-connections' | 'pty-error' | 'session-not-found' | 'reconnect-exhausted' | null;

/** Stable identities required to attach the shared terminal path to a discovered external window. */
export interface IExternalTerminalTarget {
  serverId: string;
  sessionId: string;
  windowId: string;
}

/** A terminal connection target. Rendering and controls are shared across both transports. */
export type TTerminalTarget =
  | { kind: 'managed'; sessionName: string }
  | ({ kind: 'external' } & IExternalTerminalTarget);

export type TPanelType = 'terminal' | 'claude-code' | 'codex-cli' | 'agent-sessions' | 'web-browser' | 'diff';
export type TDiffViewMode = 'split' | 'unified';
export type TDiffTab = 'changes' | 'history';

export interface IDiffSettings {
  activeTab?: TDiffTab;
  viewMode?: TDiffViewMode;
  panelOpen?: boolean;
  panelSize?: number;
}

export interface IAgentState {
  providerId: string;
  sessionId: string | null;
  jsonlPath: string | null;
  summary: string | null;
}

export interface ITab {
  id: string;
  sessionName: string;
  name: string;
  order: number;
  title?: string;
  cwd?: string;
  panelType?: TPanelType;
  agentState?: IAgentState;
  /** @deprecated use agentState; kept for disk back-compat */
  claudeSessionId?: string | null;
  /** @deprecated use agentState; kept for disk back-compat */
  claudeJsonlPath?: string | null;
  /** @deprecated use agentState; kept for disk back-compat */
  claudeSummary?: string | null;
  lastUserMessage?: string | null;
  lastCommand?: string | null;
  cliState?: TCliState;
  dismissedAt?: number | null;
  webUrl?: string | null;
  terminalRatio?: number;
  terminalCollapsed?: boolean;
}

export interface ISplitNode {
  type: 'split';
  orientation: 'horizontal' | 'vertical';
  ratio: number;
  children: [TLayoutNode, TLayoutNode];
}

export interface IPaneNode {
  type: 'pane';
  id: string;
  tabs: ITab[];
  activeTabId: string | null;
}

export type TLayoutNode = ISplitNode | IPaneNode;

export interface ILayoutData {
  root: TLayoutNode;
  activePaneId: string | null;
  diffSettings?: IDiffSettings;
  updatedAt: string;
}

export interface IWorkspace {
  /** Opt-in metadata-only trace export for future Codex launches; never execution evidence. */
  codexTrace?: { port: number; expiresAt: string };
  id: string;
  name: string;
  directories: string[];
  groupId?: string | null;
}

export interface IWorkspaceGroup {
  id: string;
  name: string;
  collapsed?: boolean;
}

export interface IWorkspacesData {
  workspaces: IWorkspace[];
  groups?: IWorkspaceGroup[];
  activeWorkspaceId?: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  updatedAt: string;
}
