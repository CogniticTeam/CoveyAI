// The colours of the flock: deep and bright for most birds, and a spark for some.
type Colour = [number, number, number];
export const palettes = {
  blue: [[.05, .13, .95], [.12, .62, 1], [.50, .16, 1]],
  violet: [[.26, .05, .95], [.68, .28, 1], [1, .22, .70]],
  aqua: [[0, .24, .62], [.04, .82, .92], [.25, 1, .62]],
  emerald: [[0, .34, .22], [.08, .88, .48], [.68, 1, .30]],
  gold: [[.55, .18, .02], [1, .62, .14], [1, .30, .16]],
  rose: [[.58, .02, .30], [1, .26, .50], [1, .62, .36]],
  ice: [[.14, .28, .62], [.62, .84, 1], [.90, .94, 1]],
  ember: [[.55, .05, .03], [1, .34, .10], [1, .76, .24]],
  indigo: [[.12, .08, .85], [.38, .42, 1], [.16, .92, 1]],
} satisfies Record<string, [Colour, Colour, Colour]>;
export type Palette = keyof typeof palettes;
