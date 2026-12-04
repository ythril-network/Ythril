/**
 * The small arithmetic every Data model file shares (D-96, the Q-1053 review): one clamp, one half, one set of 3-vector functions, so the camera, the
 * geometry, the selection and the scene never carry a copy of their own.
 */
import { describe, it, expect } from 'vitest';
import { HALF, clamp, cross, distance, dot, lerp3, midpoint, scaled, sub, unit, type Vec3 } from './vec3';

const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];

describe('vec3', () => {
  it('clamp holds a value inside its bounds, and a value already inside is unchanged', () => {
    expect([clamp(5, 0, 3), clamp(-5, 0, 3), clamp(2, 0, 3)]).toEqual([3, 0, 2]);
  });

  it('HALF is one half, and the midpoint is the point halfway', () => {
    expect(HALF).toBe(0.5);
    expect(midpoint([0, 2, -4], [4, 2, 4])).toEqual([2, 2, 0]);
  });

  it('sub, scaled and distance agree: the distance between two points is the length of their difference', () => {
    expect(sub([3, 5, 7], [1, 1, 1])).toEqual([2, 4, 6]);
    expect(scaled([1, -2, 3], 2)).toEqual([2, -4, 6]);
    expect(distance([0, 0, 0], [3, 4, 0])).toBe(5);
  });

  it('dot is the sum of the products, and zero for axes at right angles', () => {
    expect(dot([1, 2, 3], [4, 5, 6])).toBe(32);
    expect([dot(X, Y), dot(Y, Z), dot(Z, X)]).toEqual([0, 0, 0]);
  });

  it('cross is right-handed: x cross y is z, and a vector crossed with itself is nothing', () => {
    expect(cross(X, Y)).toEqual(Z);
    expect(cross(Y, Z)).toEqual(X);
    expect(cross(Z, X)).toEqual(Y);
    expect(cross([2, 3, 4], [2, 3, 4])).toEqual([0, 0, 0]);
  });

  it('unit has length one, and a zero vector stays zero, not NaN', () => {
    expect(Math.hypot(...unit([3, 4, 12]))).toBeCloseTo(1, 12);
    expect(unit([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it('lerp3 runs from the first point at 0 to the second at 1, and halfway is the midpoint', () => {
    const a: Vec3 = [1, 2, 3], b: Vec3 = [5, -2, 7];
    expect([lerp3(a, b, 0), lerp3(a, b, 1)]).toEqual([a, b]);
    expect(lerp3(a, b, HALF)).toEqual(midpoint(a, b));
  });
});
