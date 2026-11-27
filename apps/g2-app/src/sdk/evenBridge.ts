import {
  AudioInputSource,
  CreateStartUpPageContainer,
  EvenAppBridge,
  OsEventTypeList,
  TextContainerProperty,
  TextContainerUpgrade,
  validateEvenHubPageContainer,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk';

export interface HudRenderFrame {
  header: string;
  body: string;
  footer: string;
  bodyBrightness?: number;
}

export type HardwareGesture =
  | 'CLICK'
  | 'DOUBLE_CLICK'
  | 'SCROLL_UP'
  | 'SCROLL_DOWN'
  | 'LONG_PRESS_START'
  | 'LONG_PRESS_END';

export function buildStartupPageContainer(
  header = 'TAPEEAR  |  INITIALIZING...',
  body = 'Connecting to Even G2 & live market feeds...',
  footer = '[TAP: DEMO]  [SWIPE: MENU]  [HOLD: VOICE]'
): CreateStartUpPageContainer {
  const headerObj = new TextContainerProperty({
    containerID: 1,
    containerName: 'hud_header',
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height: 44,
    paddingLength: 4,
    borderWidth: 0,
    isEventCapture: 0,
    zOrderIndex: 0,
    textColor: 2,
    content: header,
  });

  const bodyObj = new TextContainerProperty({
    containerID: 2,
    containerName: 'hud_body',
    xPosition: 0,
    yPosition: 46,
    width: 576,
    height: 190,
    paddingLength: 8,
    borderWidth: 1,
    borderColor: 2,
    borderRadius: 4,
    isEventCapture: 1,
    zOrderIndex: 1,
    textColor: 4,
    content: body,
  });

  const footerObj = new TextContainerProperty({
    containerID: 3,
    containerName: 'hud_footer',
    xPosition: 0,
    yPosition: 240,
    width: 576,
    height: 48,
    paddingLength: 4,
    borderWidth: 0,
    isEventCapture: 0,
    zOrderIndex: 2,
    textColor: 3,
    content: footer,
  });

  return new CreateStartUpPageContainer({
    containerTotalNum: 3,
    textObject: [headerObj, bodyObj, footerObj],
  });
}

export class EvenG2BridgeAdapter {
  private bridge: EvenAppBridge | null = null;
  private bridgeConnected = false;
  private lastSent: HudRenderFrame = { header: '', body: '', footer: '', bodyBrightness: 4 };
  private pendingFrame: HudRenderFrame | null = null;
  private lastFlushAt = 0;
  private flushTimer: number | null = null;

  private gestureListeners = new Set<(g: HardwareGesture) => void>();
  private audioListeners = new Set<(pcm: Uint8Array) => void>();
  private mirrorListeners = new Set<(frame: HudRenderFrame, connected: boolean) => void>();

  public isBridgeConnected(): boolean {
    return this.bridgeConnected;
  }

  public getCurrentFrame(): HudRenderFrame {
    return this.lastSent;
  }

  public async init(): Promise<boolean> {
    try {
      const bridgePromise = waitForEvenAppBridge();
      const timeoutPromise = new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), 1500)
      );
      const bridge = await Promise.race([bridgePromise, timeoutPromise]);

      if (!bridge) {
        this.bridgeConnected = false;
        this.emitMirror();
        return false;
      }

      this.bridge = bridge;
      const startup = buildStartupPageContainer();
      const validation = validateEvenHubPageContainer(startup);
      if (!validation.valid) {
        console.warn('[EvenG2Bridge] Container validation warning:', validation);
      }

      await bridge.createStartUpPageContainer(startup);
      this.bridgeConnected = true;

      bridge.onEvenHubEvent((event) => {
        if (event.audioEvent?.audioPcm) {
          for (const cb of this.audioListeners) {
            cb(event.audioEvent.audioPcm);
          }
          return;
        }

        const rawType =
          event.textEvent?.eventType ??
          event.listEvent?.eventType ??
          event.sysEvent?.eventType;

        if (rawType === undefined) return;

        let gesture: HardwareGesture | null = null;
        switch (rawType) {
          case OsEventTypeList.CLICK_EVENT:
            gesture = 'CLICK';
            break;
          case OsEventTypeList.DOUBLE_CLICK_EVENT:
            gesture = 'DOUBLE_CLICK';
            break;
          case OsEventTypeList.SCROLL_TOP_EVENT:
            gesture = 'SCROLL_UP';
            break;
          case OsEventTypeList.SCROLL_BOTTOM_EVENT:
            gesture = 'SCROLL_DOWN';
            break;
          case OsEventTypeList.LONG_PRESS_EVENT:
            gesture = 'LONG_PRESS_START';
            break;
          case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
            gesture = 'LONG_PRESS_END';
            break;
        }

        if (gesture) {
          this.emitGesture(gesture);
        }
      });

      this.emitMirror();
      return true;
    } catch (err) {
      console.info('[EvenG2Bridge] Running in Companion Browser Mirror mode:', err);
      this.bridgeConnected = false;
      this.emitMirror();
      return false;
    }
  }

  public onGesture(cb: (g: HardwareGesture) => void): () => void {
    this.gestureListeners.add(cb);
    return () => this.gestureListeners.delete(cb);
  }

  public onAudioPcm(cb: (pcm: Uint8Array) => void): () => void {
    this.audioListeners.add(cb);
    return () => this.audioListeners.delete(cb);
  }

  public onMirrorUpdate(cb: (frame: HudRenderFrame, connected: boolean) => void): () => void {
    this.mirrorListeners.add(cb);
    cb(this.lastSent, this.bridgeConnected);
    return () => this.mirrorListeners.delete(cb);
  }

  public emitGesture(gesture: HardwareGesture): void {
    for (const cb of this.gestureListeners) {
      cb(gesture);
    }
  }

  public async setMicEnabled(enabled: boolean): Promise<boolean> {
    if (!this.bridge) return false;
    try {
      return await this.bridge.audioControl(enabled, AudioInputSource.Glasses);
    } catch {
      return false;
    }
  }

  public renderFrame(frame: HudRenderFrame): void {
    this.pendingFrame = frame;
    const now = Date.now();
    const elapsed = now - this.lastFlushAt;

    if (elapsed >= 250) {
      void this.flushFrame();
    } else if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        void this.flushFrame();
      }, 250 - elapsed);
    }
  }

  private async flushFrame(): Promise<void> {
    const next = this.pendingFrame;
    if (!next) return;
    this.pendingFrame = null;
    this.lastFlushAt = Date.now();

    const prev = this.lastSent;
    const bodyColor = next.bodyBrightness ?? 4;

    if (
      prev.header === next.header &&
      prev.body === next.body &&
      prev.footer === next.footer &&
      prev.bodyBrightness === bodyColor
    ) {
      return;
    }

    this.lastSent = { ...next, bodyBrightness: bodyColor };
    this.emitMirror();

    if (!this.bridge) return;

    try {
      if (prev.header !== next.header) {
        await this.bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: 1,
            containerName: 'hud_header',
            content: next.header,
            textColor: 2,
          })
        );
      }
      if (prev.body !== next.body || prev.bodyBrightness !== bodyColor) {
        await this.bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: 2,
            containerName: 'hud_body',
            content: next.body,
            textColor: bodyColor,
          })
        );
      }
      if (prev.footer !== next.footer) {
        await this.bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: 3,
            containerName: 'hud_footer',
            content: next.footer,
            textColor: 3,
          })
        );
      }
    } catch (err) {
      console.warn('[EvenG2Bridge] textContainerUpgrade warning:', err);
    }
  }

  private emitMirror(): void {
    for (const cb of this.mirrorListeners) {
      cb(this.lastSent, this.bridgeConnected);
    }
  }
}
