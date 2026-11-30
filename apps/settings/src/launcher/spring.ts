/**
 * Animaciones con resortes, como las de macOS e iOS: en vez de una curva
 * fija, la posición sigue a un resorte amortiguado (rigidez, amortiguación,
 * masa). La curva se muestrea y se entrega como `linear(...)` de CSS, que
 * el navegador interpola sin JavaScript en cada cuadro.
 */

export interface Spring {
  stiffness: number;
  damping: number;
  mass?: number;
}

export interface SpringCurve {
  /** Valor para `transition-timing-function` o `animation-timing-function`. */
  easing: string;
  /** Lo que tarda en quedar quieto, en milisegundos. */
  duration: number;
}

/** Posición (0 → 1) de un resorte que parte quieto en 0, a los `t` segundos. */
export function springAt({ stiffness, damping, mass = 1 }: Spring, t: number): number {
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(omegaD * t) + ((zeta * omega) / omegaD) * Math.sin(omegaD * t));
  }
  // Crítico o sobreamortiguado: sin rebote.
  return 1 - Math.exp(-omega * t) * (1 + omega * t);
}

/** Muestrea el resorte hasta que se queda quieto (a menos de 1/1000). */
export function springCurve(spring: Spring, samples = 48): SpringCurve {
  const step = 1 / 120;
  let settled = 0;
  for (let t = 0; t < 4; t += step) {
    const value = springAt(spring, t);
    const next = springAt(spring, t + step);
    if (Math.abs(1 - value) < 0.001 && Math.abs(next - value) < 0.0005) {
      settled = t;
      break;
    }
    settled = t;
  }
  const points: string[] = [];
  for (let index = 0; index <= samples; index++) {
    const value = index === samples ? 1 : springAt(spring, (settled * index) / samples);
    points.push(String(Math.round(value * 10000) / 10000));
  }
  return { easing: `linear(${points.join(", ")})`, duration: Math.round(settled * 1000) };
}

/** Los resortes de Muelle, con nombres como los de SwiftUI. */
export const SPRINGS = {
  /** Cambio de página y reordenar: rápido, sin rebote visible. */
  smooth: { stiffness: 210, damping: 30 },
  /** Abrir carpetas, el abanico y Spotlight: un rebote leve. */
  snappy: { stiffness: 320, damping: 24 },
  /** Lo que aparece "saltando": se nota el rebote. */
  bouncy: { stiffness: 260, damping: 16 },
} satisfies Record<string, Spring>;

/** Deja cada resorte en variables CSS: `--spring-smooth` y `--spring-smooth-ms`. */
export function installSprings(root: HTMLElement = document.documentElement): void {
  for (const [name, spring] of Object.entries(SPRINGS)) {
    const curve = springCurve(spring);
    root.style.setProperty(`--spring-${name}`, curve.easing);
    root.style.setProperty(`--spring-${name}-ms`, `${curve.duration}ms`);
  }
}
