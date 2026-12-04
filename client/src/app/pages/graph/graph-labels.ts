/**
 * Which dots of the cloud carry a name label (Q-1075): stub, built in the next commit.
 */
export const LABEL_MIN_PX = 14;
export const LABEL_CAP = 45;

export type LabelKind = 'hover' | 'pick' | 'match' | 'member' | 'near';

export interface LabelScene {
  readonly projected: Float32Array;
  readonly alpha: Float32Array;
  readonly names: readonly string[];
  readonly degree: Int32Array;
  readonly width: number;
  readonly height: number;
  readonly hover: number;
  readonly picked: number;
  readonly matches: readonly number[];
  readonly members: ArrayLike<number> | null;
}

export interface PlacedLabel {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly kind: LabelKind;
}

export function chooseLabels(_scene: LabelScene): PlacedLabel[] {
  return [];
}
