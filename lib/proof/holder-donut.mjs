/** Ring geometry for the holder-share donut. Stroke dashes stay on one circle. */

export const HOLDER_RING_RADIUS = 42;
export const HOLDER_RING_CENTER = 60;

/**
 * @param {{ value?: number }[]} parts
 * @returns {{ largeArcFlag: 0 | 1, sweep: number, length: number, circumference: number, radius: number, center: number, startAngle: number, dasharray: [number, number], dashoffset: number }[]}
 */
export function holderRingGeometry(parts) {
  const values = (Array.isArray(parts) ? parts : []).map(part => {
    const value = Number(part && part.value);
    return Number.isFinite(value) && value > 0 ? value : 0;
  });
  const total = values.reduce((sum, value) => sum + value, 0) || 1;
  const radius = HOLDER_RING_RADIUS;
  const circumference = 2 * Math.PI * radius;
  let traveled = 0;
  return values.map(value => {
    const sweep = (value / total) * Math.PI * 2;
    const length = (value / total) * circumference;
    const startAngle = -Math.PI / 2 + traveled / radius;
    const segment = {
      largeArcFlag: sweep > Math.PI ? 1 : 0,
      sweep,
      length,
      circumference,
      radius,
      center: HOLDER_RING_CENTER,
      startAngle,
      dasharray: [length, circumference - length],
      dashoffset: -traveled,
    };
    traveled += length;
    return segment;
  });
}
