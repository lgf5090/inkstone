import { afterEach, describe, expect, it } from 'vitest';
import { clampOutlineWidth, loadOutlineWidth, OUTLINE_DEFAULT_WIDTH, OUTLINE_MAX_WIDTH, OUTLINE_MIN_WIDTH, saveOutlineWidth } from './outline-width';

describe('outline width preference', () => {
  afterEach(() => localStorage.clear());

  it('defaults to 220px and clamps stored values to the 180-320 range', () => {
    expect(loadOutlineWidth()).toBe(220);
    expect(clampOutlineWidth(10)).toBe(OUTLINE_MIN_WIDTH);
    expect(clampOutlineWidth(999)).toBe(OUTLINE_MAX_WIDTH);
    expect(clampOutlineWidth(Number.NaN)).toBe(OUTLINE_DEFAULT_WIDTH);
  });

  it('persists the clamped width across reloads', () => {
    saveOutlineWidth(264);
    expect(loadOutlineWidth()).toBe(264);
    localStorage.setItem('inkstone:outline-width', 'oops');
    expect(loadOutlineWidth()).toBe(OUTLINE_DEFAULT_WIDTH);
  });
});
