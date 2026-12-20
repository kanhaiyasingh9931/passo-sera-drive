export interface ControlInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export class Controls {
  private keys = new Set<string>();
  private touchState = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
  };

  private smoothSteer = 0;
  private smoothThrottle = 0;
  private smoothBrake = 0;

  private onCameraToggle?: () => void;
  private onReset?: () => void;
  private onFirstInput?: () => void;
  private hasInteracted = false;

  constructor(callbacks: {
    onCameraToggle?: () => void;
    onReset?: () => void;
    onFirstInput?: () => void;
  }) {
    this.onCameraToggle = callbacks.onCameraToggle;
    this.onReset = callbacks.onReset;
    this.onFirstInput = callbacks.onFirstInput;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    this.bindTouchButton('touch-left', 'left');
    this.bindTouchButton('touch-right', 'right');
    this.bindTouchButton('touch-gas', 'gas');
    this.bindTouchButton('touch-brake', 'brake');
    this.bindTouchButton('touch-handbrake', 'handbrake');
  }

  private notifyInteraction(): void {
    if (!this.hasInteracted) {
      this.hasInteracted = true;
      this.onFirstInput?.();
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    this.notifyInteraction();
    const code = e.code;
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (!e.repeat) {
      if (code === 'KeyC') this.onCameraToggle?.();
      if (code === 'KeyR') this.onReset?.();
    }

    this.keys.add(code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private bindTouchButton(
    elementId: string,
    key: keyof Controls['touchState']
  ): void {
    const el = document.getElementById(elementId);
    if (!el) return;

    const setActive = (active: boolean) => {
      this.notifyInteraction();
      this.touchState[key] = active;
      el.classList.toggle('active', active);
    };

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      setActive(true);
    });
    el.addEventListener('pointerup', (e) => {
      e.preventDefault();
      setActive(false);
    });
    el.addEventListener('pointercancel', () => setActive(false));
  }

  public update(dt: number): ControlInput {
    const rawGas =
      this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touchState.gas ? 1 : 0;
    const rawBrake =
      this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touchState.brake ? 1 : 0;

    const left =
      this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touchState.left ? 1 : 0;
    const right =
      this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touchState.right ? 1 : 0;
    const rawSteer = left - right;

    const handbrake = this.keys.has('Space') || this.touchState.handbrake;

    // Smooth analog-like ramping so digital inputs feel fluid and never twitchy
    const steerRate = rawSteer !== 0 ? 7.5 : 10.5;
    this.smoothSteer += (rawSteer - this.smoothSteer) * Math.min(1, steerRate * dt);

    const pedalRate = 9.0;
    this.smoothThrottle += (rawGas - this.smoothThrottle) * Math.min(1, pedalRate * dt);
    this.smoothBrake += (rawBrake - this.smoothBrake) * Math.min(1, pedalRate * dt);

    return {
      throttle: this.smoothThrottle,
      brake: this.smoothBrake,
      steer: Math.abs(this.smoothSteer) < 0.005 ? 0 : this.smoothSteer,
      handbrake,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
  }
}
