/**
 * A letterhead is an image the business uploads once. Every sales invoice (screen, print and PDF)
 * is laid out on it from then on.
 * - "header": a strip across the top (logo, name, address). The invoice starts below it.
 * - "page": a full A4 page (header and footer artwork). The invoice sits between `top` and `bottom`,
 *   given as a percentage of the page height kept clear at each edge.
 */
export type Letterhead = {
  dataUrl: string;
  mode: "header" | "page";
  top: number;
  bottom: number;
  fileName?: string;
  updatedAt?: string;
};

export const LETTERHEAD_MAX_BYTES = 2_500_000;

/** A page taller than 1.2× its width is treated as a full page; anything wider is a header strip. */
export function guessMode(width: number, height: number): Letterhead["mode"] {
  return height / width > 1.2 ? "page" : "header";
}
