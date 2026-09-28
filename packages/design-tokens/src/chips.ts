import { palette } from './tokens.ts';

/**
 * The status-chip vocabulary (Main.html, "סטטוסים"): six looks, shared by the
 * web and the phone so a visit reads the same on both.
 */
export const CHIP_TONES = [
  'planned',
  'inProgress',
  'done',
  'sos',
  'awaitingPayment',
  'cancelled',
] as const;
export type ChipTone = (typeof CHIP_TONES)[number];

export interface ChipLook {
  background: string;
  text: string;
  /** Border colour, or null for a borderless chip. */
  border: string | null;
}

export const chipLooks: Readonly<Record<ChipTone, ChipLook>> = {
  planned: { background: palette.sky, text: palette.blueDeep, border: null },
  inProgress: { background: palette.tint, text: palette.warnText, border: palette.gold },
  done: { background: palette.mint, text: palette.successText, border: null },
  sos: { background: palette.errBg, text: palette.errText, border: palette.errBorder },
  awaitingPayment: { background: palette.blueDeep, text: palette.white, border: null },
  cancelled: { background: palette.white, text: palette.muted, border: palette.sand },
};
