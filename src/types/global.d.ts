export {};

declare global {
  interface Window {
    mashforge?: {
      platform: string;
      isElectron: boolean;
      minimize: () => void;
      maximize: () => void;
      close: () => void;
      isMaximized: () => Promise<boolean>;
      onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
      openExternal: (url: string) => boolean | void;
      onDeepLink: (cb: (path: string) => void) => () => void;
      readyForDeepLinks?: () => void;
      appVersion: string;
      isRemoteServer: boolean;
    };
  }
}
