// Receipt contents stay in memory, only while explicitly debugging.
export type ReceiptDebugEvent = { stage: string; elapsedMs: number; data: unknown };
export type ReceiptDebug = (stage: string, data: unknown) => void;
export const receiptError = (error: unknown) =>
  error instanceof Error ? error.message : 'Receipt processing failed.';
