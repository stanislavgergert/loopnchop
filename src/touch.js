// Phone controls: the left thumb steers, the right thumb presses the buttons and slides to move the crosshair.
const REACH = 44; // px from the middle to full speed
const DEAD = 0.15; // a resting thumb must not creep

export const isTouch = globalThis.matchMedia?.('(pointer: coarse)'); // the page's CSS uses the same query

// 0,0 at rest; otherwise a direction with a length up to 1.
export function stickAt(dx, dy) {
  const length = Math.hypot(dx, dy) / REACH;
  if (length < DEAD) return { x: 0, y: 0 };
  const k = 1 / REACH / Math.max(1, length);
  return { x: dx * k, y: dy * k };
}

// onSlide(dx, dy) in px. onButton(name, down) for every [data-press] button. The returned stick is live.
export function createTouch(pad, { onSlide, onButton }) {
  const base = pad.querySelector('.stick'), knob = base.firstElementChild;
  const stick = { x: 0, y: 0 };
  const fingers = new Map(); // pointer id: where it was, and what it holds

  function steer(dx, dy) {
    Object.assign(stick, stickAt(dx, dy));
    knob.style.translate = `${stick.x * REACH}px ${stick.y * REACH}px`;
  }

  pad.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-tap]')) return; // an ordinary button
    e.preventDefault(); // otherwise the browser adds a mouse click to the touch
    const { clientX: x, clientY: y } = e;
    const button = e.target.closest('[data-press]');
    const steering = !button && x < innerWidth * 0.45;
    if (steering) {
      if ([...fingers.values()].some((f) => f.steering)) return;
      const box = base.getBoundingClientRect(); // the stick jumps to the thumb
      base.style.translate = `${x - box.left - box.width / 2}px ${y - box.top - box.height / 2}px`;
    }
    fingers.set(e.pointerId, { x, y, steering, button });
    button?.classList.add('down');
    if (button) onButton(button.dataset.press, true);
  });

  addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    if (f.steering) return steer(e.clientX - f.x, e.clientY - f.y);
    onSlide(e.clientX - f.x, e.clientY - f.y);
    f.x = e.clientX;
    f.y = e.clientY;
  });

  function lift(e) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    if (f.steering) {
      steer(0, 0);
      base.style.translate = '';
    }
    f.button?.classList.remove('down');
    if (f.button) onButton(f.button.dataset.press, false);
  }
  addEventListener('pointerup', lift);
  addEventListener('pointercancel', lift);
  pad.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press
  return stick;
}
