import { invoke } from "@tauri-apps/api/core";
import { TimelineSnapshot } from "./previewClient";

/** 聲音固定的規格，要和 Rust 的 audio.rs 一致 */
const SAMPLE_RATE = 48000;
const CHANNELS = 2;

/** 每次向 Rust 要多長的聲音（取樣點） */
const CHUNK_FRAMES = SAMPLE_RATE / 4;
/** 提前排程多長的聲音（取樣點）；介面卡頓時間在這之內時聲音不會中斷 */
const BUFFER_FRAMES = SAMPLE_RATE;
/** 開始播放或接不上時，第一段聲音排在多久之後（取樣點），留時間給音效裝置 */
const START_DELAY_FRAMES = Math.round(SAMPLE_RATE * 0.03);
/** 聲音時鐘停住超過這麼久，就當作沒有音效裝置，改用系統時鐘 */
const CLOCK_STALL_MS = 1000;

/** 音量改變時花多久過渡（秒），避免爆音 */
const GAIN_RAMP_SECONDS = 0.02;

const toFrames = (seconds: number) => Math.round(seconds * SAMPLE_RATE);

/** 一次連續的播放。跳轉或停止時整個丟掉，較慢回來的舊聲音就不會被排進新的播放。 */
interface Session {
  /** 開始播放的時間點（秒） */
  start: number;
  /** 下一段要取得的聲音，在時間軸上的位置（取樣點） */
  nextFrame: number;
  /** 時間軸上的 frame 會在聲音時鐘走到 contextFrame 時播出；第一段聲音排程後才有值 */
  anchor: { frame: number; contextFrame: number } | null;
  sources: Set<AudioBufferSourceNode>;
  fetching: boolean;
  /** 上次回報的位置，時間游標不會倒退 */
  position: number;
  /** 改用系統時鐘無聲播放時，開始的時刻（performance.now()）和位置 */
  silent: { since: number; from: number } | null;
}

/**
 * 播放編輯區的聲音，並且是播放中時間游標的時鐘（ADR 0003）。
 * 向 Rust 分段要混好的聲音，用 Web Audio 提前約 1 秒排程；時間游標的位置由聲音時鐘換算。
 * 聲音還沒準備好時位置會停住等待。沒有音效裝置時改用系統時鐘。
 */
export class AudioPlayer {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private gainValue = 1;
  private session: Session | null = null;
  private endFrame = 0;
  /** 目前快照的內容，用來判斷聲音有沒有改變 */
  private tracksKey = "[]";
  private snapshotSent: Promise<unknown> = Promise.resolve();
  /** 聲音時鐘上次前進的時刻，用來判斷音效裝置能不能用 */
  private clock = { contextTime: 0, seenAt: 0 };
  /** 上次播放時音效裝置不能用。下次直接無聲播放、不用再等，裝置恢復後才切回有聲 */
  private deviceFailed = false;

  /**
   * 更新 Rust 端的快照；之後取得的聲音會等它送到。`end` 是最後一個片段的結尾（秒）。
   * 正在播放時，丟掉已排程的舊聲音，從目前位置重新取得。
   */
  setTimeline(snapshot: TimelineSnapshot, end: number) {
    // 沒有片段的軌道不影響聲音；匯入素材、新增軌道時內容沒變，不用重新取得
    const tracks = snapshot.tracks.filter((t) => t.clips.length > 0);
    const tracksKey = JSON.stringify(tracks);
    if (tracksKey === this.tracksKey) return;
    this.tracksKey = tracksKey;
    this.endFrame = toFrames(end);
    // 依序送出，Rust 最後留下的一定是最新的快照
    this.snapshotSent = this.snapshotSent.then(() =>
      invoke("set_audio_timeline", { snapshot: { tracks } }).catch((e) => console.error("更新聲音快照失敗", e)),
    );
    if (this.session) this.jump(this.session.position);
  }

  /** 從 `time`（秒）開始播放；正在播放時會丟掉已排程的聲音，改從新位置播放。 */
  play(time: number) {
    this.dropSession();
    this.openContext();
    this.clock = { contextTime: this.context?.currentTime ?? 0, seenAt: performance.now() };
    this.session = {
      start: time,
      nextFrame: toFrames(time),
      anchor: null,
      sources: new Set(),
      fetching: false,
      position: time,
      silent: this.context && !this.deviceFailed ? null : { since: performance.now(), from: time },
    };
    this.fill(this.session);
  }

  /** 音量：1 是原始音量，0 完全無聲。播放中立即生效，不用重新取得聲音。 */
  setGain(value: number) {
    this.gainValue = value;
    if (!this.context || !this.gain) return;
    const { gain } = this.gain;
    const now = this.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(value, now + GAIN_RAMP_SECONDS);
  }

  /** 正在播放時，改從 `time`（秒）繼續播放；沒有在播放時不動作。 */
  jump(time: number) {
    if (this.session) this.play(time);
  }

  /** 立刻停止出聲。 */
  stop() {
    this.dropSession();
    if (this.deviceFailed) {
      // 音效裝置有問題的 context 不一定能恢復，下次播放時重新建立
      void this.context?.close().catch(() => {});
      this.context = null;
      this.gain = null;
    } else {
      // 不播放時讓音效裝置休息
      void this.context?.suspend().catch(() => {});
    }
  }

  /** 播放中目前聽到的時間點（秒）。沒有在播放時是 null。 */
  position(): number | null {
    this.watchClock();
    const session = this.session;
    if (!session) return null;
    session.position = Math.max(session.position, this.currentPosition(session));
    return session.position;
  }

  private currentPosition(session: Session): number {
    const end = this.endFrame / SAMPLE_RATE;
    if (session.silent) {
      return Math.min(end, session.silent.from + (performance.now() - session.silent.since) / 1000);
    }
    if (!session.anchor || !this.context) return session.start;
    const { frame, contextFrame } = session.anchor;
    // currentTime 是已經交給音效裝置的時間，扣掉輸出延遲才是現在聽到的聲音
    const heard = (this.context.currentTime - (this.context.outputLatency || 0)) * SAMPLE_RATE;
    // 聲音接不上時，停在已取得的聲音的結尾等待
    return Math.min(Math.max(frame, frame + heard - contextFrame), session.nextFrame) / SAMPLE_RATE;
  }

  /** 聲音時鐘停住太久就改用系統時鐘；之後又開始前進時，切回有聲播放。 */
  private watchClock() {
    const session = this.session;
    if (!session || !this.context) return;
    const now = performance.now();
    const contextTime = this.context.currentTime;
    if (contextTime !== this.clock.contextTime) {
      this.clock = { contextTime, seenAt: now };
      if (this.deviceFailed) {
        this.deviceFailed = false;
        this.play(this.currentPosition(session));
      }
    } else if (!session.silent && now - this.clock.seenAt > CLOCK_STALL_MS) {
      console.warn("沒有可用的音效裝置，改為無聲播放");
      this.deviceFailed = true;
      this.silence(session);
      session.silent = { since: now, from: session.position };
    }
  }

  private openContext() {
    if (!this.context) {
      try {
        this.context = new AudioContext({ sampleRate: SAMPLE_RATE });
        this.gain = this.context.createGain();
        this.gain.gain.value = this.gainValue;
        this.gain.connect(this.context.destination);
      } catch (e) {
        console.error("無法使用音效裝置", e);
        this.context = null;
        return;
      }
    }
    void this.context.resume().catch((e) => console.error("無法啟動音效裝置", e));
  }

  private dropSession() {
    if (this.session) this.silence(this.session);
    this.session = null;
  }

  private silence(session: Session) {
    for (const source of session.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    session.sources.clear();
  }

  /** 取得聲音，直到緩衝夠長或到達結尾。同一次播放一次只有一個請求。 */
  private async fill(session: Session) {
    if (session.fetching) return;
    session.fetching = true;
    try {
      while (this.session === session && !session.silent && this.needsMore(session)) {
        const start = session.nextFrame;
        const frames = Math.min(CHUNK_FRAMES, this.endFrame - start);
        const samples = await this.fetch(start, frames);
        if (this.session !== session || session.silent) return;
        this.schedule(session, samples, frames);
      }
    } finally {
      session.fetching = false;
    }
  }

  private needsMore(session: Session): boolean {
    if (session.nextFrame >= this.endFrame) return false;
    if (!session.anchor || !this.context) return true;
    const { frame, contextFrame } = session.anchor;
    const scheduledUntil = contextFrame + session.nextFrame - frame;
    return scheduledUntil - this.context.currentTime * SAMPLE_RATE < BUFFER_FRAMES;
  }

  private async fetch(startFrame: number, frames: number): Promise<Float32Array> {
    try {
      await this.snapshotSent;
      return new Float32Array(await invoke<ArrayBuffer>("mix_audio", { startFrame, frames }));
    } catch (e) {
      console.error("取得聲音失敗，這一段改為靜音", e);
      return new Float32Array(frames * CHANNELS);
    }
  }

  private schedule(session: Session, samples: Float32Array, frames: number) {
    const { context, gain } = this;
    if (!context || !gain) return;
    const buffer = context.createBuffer(CHANNELS, frames, SAMPLE_RATE);
    for (let channel = 0; channel < CHANNELS; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < frames; i++) data[i] = samples[i * CHANNELS + channel];
    }

    // 接在前一段後面；第一段、或前一段已經播完時，從現在重新開始計時
    const now = Math.ceil(context.currentTime * SAMPLE_RATE);
    const frame = session.nextFrame;
    let at = session.anchor ? session.anchor.contextFrame + frame - session.anchor.frame : -1;
    if (at < now) {
      at = now + START_DELAY_FRAMES;
      session.anchor = { frame, contextFrame: at };
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    // 用播完的事件補充緩衝，不用計時器：視窗縮小時計時器會變慢
    source.onended = () => {
      session.sources.delete(source);
      void this.fill(session);
    };
    source.start(at / SAMPLE_RATE);
    session.sources.add(source);
    session.nextFrame = frame + frames;
  }
}
