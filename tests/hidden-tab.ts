import { expect, spyOn } from 'bun:test';
import type { Window } from 'happy-dom';

export function checkHiddenTab(
  win: Window,
  start: () => { dispose(): void },
  scenario: 'drain' | 'switch',
) {
  const doc = win.document;
  doc.body.innerHTML = '<span class="discount_final_price">$10.00</span>'.repeat(256);
  let hidden = true;
  Object.defineProperties(doc, {
    hidden: { get: () => hidden },
    visibilityState: { get: () => hidden ? 'hidden' : 'visible' },
  });
  const toggle = () => {
    hidden = !hidden;
    doc.dispatchEvent(new win.Event('visibilitychange'));
  };

  // Both happy-dom and the engine use the host performance clock.
  let time = 100;
  const clock = spyOn(performance, 'now').mockImplementation(() => time += 0.5);
  const add = spyOn(doc, 'addEventListener');
  const remove = spyOn(doc, 'removeEventListener');
  const timers = new Map<number, () => void>();
  let id = 0;
  const timer = spyOn(win, 'setTimeout').mockImplementation((fn, delay) => {
    expect(delay).toBe(50);
    timers.set(++id, fn as () => void);
    return id;
  });
  const clear = spyOn(win, 'clearTimeout').mockImplementation(key => { timers.delete(Number(key)); });
  // Never invoke animation frame callbacks, even during the brief visible interval.
  const frame = spyOn(win, 'requestAnimationFrame').mockReturnValue(42);
  const cancel = spyOn(win, 'cancelAnimationFrame').mockImplementation(() => {});
  try {
    const instance = start();
    const listener = add.mock.calls.find(([name]) => name === 'visibilitychange')?.[1];
    expect(listener).toBeFunction();
    expect(doc.body.textContent).toContain('$');
    expect(timers.size).toBe(1);
    expect(frame).not.toHaveBeenCalled();
    if (scenario === 'drain') {
      while (timers.size && id <= 256) {
        expect(timers.size).toBe(1);
        const [key, run] = timers.entries().next().value!;
        timers.delete(key);
        time += 50;
        run();
      }
      expect(id).toBeGreaterThan(1);
      expect(timers.size).toBe(0);
      expect(frame).not.toHaveBeenCalled();
      expect(doc.body.textContent).not.toContain('$');
      expect(doc.body.textContent).toBe('100.00 TL'.repeat(256));
    } else {
      toggle();
      expect(timers.size).toBe(0);
      expect(frame).toHaveBeenCalledTimes(1);
      toggle();
      expect(cancel).toHaveBeenCalledWith(42);
      expect(timers.size).toBe(1);
    }
    instance.dispose();
    expect(remove).toHaveBeenCalledWith('visibilitychange', listener);
    expect(timers.size).toBe(0);
    toggle();
    expect(frame).toHaveBeenCalledTimes(scenario === 'switch' ? 1 : 0);
  } finally {
    for (const spy of [clock, add, remove, timer, clear, frame, cancel]) spy.mockRestore();
  }
}
