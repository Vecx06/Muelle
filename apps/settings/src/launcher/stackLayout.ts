/** Geometría de las Pilas del dock (abanico y cuadrícula), sin DOM. */

export type StackView = "fan" | "grid";
export type StackPreference = "auto" | StackView;
export type DockEdge = "bottom" | "left" | "right";

/** Más elementos que esto no caben bien en un abanico. */
export const FAN_LIMIT = 10;

/**
 * Como "Automático" en macOS: abanico con pocos elementos y el dock abajo;
 * si no, cuadrícula.
 */
export function chooseStackView(preference: StackPreference, count: number, edge: DockEdge): StackView {
  if (preference !== "auto") return preference;
  return edge === "bottom" && count <= FAN_LIMIT ? "fan" : "grid";
}

export interface FanSpot {
  /** Centro del ícono, en píxeles CSS de la ventana. */
  x: number;
  y: number;
  /** Giro en grados: el abanico se abre hacia la derecha al subir. */
  rotate: number;
}

/**
 * Los `count` lugares del abanico, del más cercano al dock (0) al más alto.
 * `anchor` es el centro del ícono de la pila, arriba del dock. Sube en una
 * curva suave hacia la derecha, como el abanico de macOS.
 */
export function fanLayout(count: number, anchor: { x: number; y: number }, scale: number): FanSpot[] {
  const step = 62 * scale;
  const start = 52 * scale;
  const spots: FanSpot[] = [];
  for (let index = 0; index < count; index++) {
    const t = count > 1 ? index / (count - 1) : 0;
    // Curva cuadrática: casi vertical abajo, más inclinada arriba.
    const drift = 70 * scale * t * t * Math.min(1, count / 6);
    spots.push({
      x: anchor.x + drift,
      y: anchor.y - start - index * step,
      rotate: 9 * t * t * Math.min(1, count / 6),
    });
  }
  return spots;
}

export interface GridMetrics {
  columns: number;
  rows: number;
  width: number;
  height: number;
  cell: number;
}

/** Tamaño del panel de cuadrícula: hasta 6 columnas y 4 filas visibles. */
export function gridMetrics(count: number, scale: number): GridMetrics {
  const cell = 96 * scale;
  const columns = Math.max(3, Math.min(6, Math.ceil(Math.sqrt(count * 1.6))));
  const rows = Math.max(1, Math.min(4, Math.ceil(count / columns)));
  return {
    columns,
    rows,
    cell,
    width: columns * cell + 32 * scale,
    height: rows * (cell + 18 * scale) + 64 * scale,
  };
}
