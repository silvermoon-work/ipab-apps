declare module "jsdom" {
  export interface ConstructorOptions {
    readonly url?: string | undefined;
    readonly runScripts?: "dangerously" | "outside-only" | undefined;
    readonly pretendToBeVisual?: boolean | undefined;
    readonly beforeParse?:
      ((window: Window & typeof globalThis) => void) | undefined;
  }

  export class JSDOM {
    readonly window: Window & typeof globalThis;
    constructor(html?: string, options?: ConstructorOptions);
  }
}
