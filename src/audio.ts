export class EngineAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private tireGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private initialized = false;
  private muted = false;

  public unlock(): void {
    if (!this.initialized) {
      this.init();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private init(): void {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.32;
    masterGain.connect(ctx.destination);
    this.masterGain = masterGain;

    // Soft-clipper waveshaper for warm exhaust growl
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = ((3 + 12) * x * 20 * (Math.PI / 180)) / (Math.PI + 12 * Math.abs(x));
    }
    shaper.curve = curve;

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 260;
    engineFilter.Q.value = 2.2;
    this.engineFilter = engineFilter;

    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.18;
    this.engineGain = engineGain;

    shaper.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(masterGain);

    const oscPrimary = ctx.createOscillator();
    oscPrimary.type = 'sawtooth';
    oscPrimary.frequency.value = 55;

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = 'sawtooth';
    oscHarmonic.frequency.value = 110;
    oscHarmonic.detune.value = 7;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'triangle';
    oscSub.frequency.value = 27.5;

    const g1 = ctx.createGain();
    g1.gain.value = 0.5;
    const g2 = ctx.createGain();
    g2.gain.value = 0.28;
    const g3 = ctx.createGain();
    g3.gain.value = 0.45;

    oscPrimary.connect(g1).connect(shaper);
    oscHarmonic.connect(g2).connect(shaper);
    oscSub.connect(g3).connect(shaper);

    oscPrimary.start();
    oscHarmonic.start();
    oscSub.start();

    this.oscPrimary = oscPrimary;
    this.oscHarmonic = oscHarmonic;
    this.oscSub = oscSub;

    // Procedural tire drift hiss (and reusable noise buffer for crash/splash/whoosh SFX)
    const bufferSize = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    this.noiseBuffer = noiseBuffer;
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;

    const tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1150;
    tireFilter.Q.value = 3.2;

    const tireGain = ctx.createGain();
    tireGain.gain.value = 0;
    this.tireGain = tireGain;

    noiseSrc.connect(tireFilter).connect(tireGain).connect(masterGain);
    noiseSrc.start();

    this.initialized = true;
  }

  public update(rpm: number, throttle: number, slipIntensity: number): void {
    if (!this.initialized || !this.ctx || !this.oscPrimary || !this.oscHarmonic || !this.oscSub) {
      return;
    }

    const now = this.ctx.currentTime;
    const clampedRpm = Math.max(850, Math.min(8200, rpm));
    // Map RPM (900..8000) to fundamental exhaust frequency (~38..210 Hz)
    const baseFreq = 26 + (clampedRpm / 8000) * 185;

    this.oscPrimary.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscHarmonic.frequency.setTargetAtTime(baseFreq * 2.0, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);

    if (this.engineFilter && this.engineGain) {
      const cutoff = 180 + (clampedRpm / 8000) * 1450 + throttle * 650;
      this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
      const vol = 0.14 + throttle * 0.2 + (clampedRpm / 8000) * 0.12;
      this.engineGain.gain.setTargetAtTime(vol, now, 0.04);
    }

    if (this.tireGain) {
      const tireVol = Math.min(0.22, Math.max(0, slipIntensity * 0.22));
      this.tireGain.gain.setTargetAtTime(tireVol, now, 0.05);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.32, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /** Metallic crash thud + short crunch burst when colliding with cars, trees, or boulders. */
  public playImpact(strength = 1.0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const s = Math.min(1.2, Math.max(0.3, strength));

    // Low bass thud
    const thud = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(115, now);
    thud.frequency.exponentialRampToValueAtTime(32, now + 0.22);
    thudGain.gain.setValueAtTime(0.45 * s, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    thud.connect(thudGain).connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.26);

    // Metallic crunch noise
    const crunch = this.ctx.createBufferSource();
    crunch.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.Q.value = 1.1;
    const cGain = this.ctx.createGain();
    cGain.gain.setValueAtTime(0.36 * s, now);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    crunch.connect(filter).connect(cGain).connect(this.masterGain);
    crunch.start(now);
    crunch.stop(now + 0.20);
  }

  /** Crisp water splash spray sound when entering the alpine lake or ocean. */
  public playSplash(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1800, now);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.48);
    filter.Q.value = 0.8;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.55);
  }

  /** Punchy Doppler air whoosh on high-speed traffic near-miss. */
  public playNearMiss(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(340, now);
    filter.frequency.exponentialRampToValueAtTime(1650, now + 0.12);
    filter.frequency.exponentialRampToValueAtTime(240, now + 0.34);
    filter.Q.value = 2.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.32, now + 0.11);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.38);
  }
}
