import type { ReceiptDebug } from './receipt-debug';
import { receiptError } from './receipt-debug';
import type { ScanResult } from './api';
import { parseReceiptText, type RecognizedReceipt } from './receipt-text';
import type { ReceiptFile } from './receipts';
import { RECEIPT_MAX_BYTES, RECEIPT_MIME_TYPES } from './receipts';
import { applyReceiptAudit, clearDeviceReceipt, type ReceiptAudit } from './receipt-audit';
import { extractedReceiptDraft } from './receipt-extraction';
import { receiptReviewMatches } from './local-ai-prompts';
export type ReceiptProcessing = {
  result: ScanResult;
  engine: 'device';
  recognizedText: string;
  audit: ReceiptAudit;
  needsReview: boolean;
};
export async function processReceipt(
  file: ReceiptFile,
  operations: {
    recognize: (uri: string) => Promise<RecognizedReceipt>;
    classify: (document: RecognizedReceipt, draft: ScanResult) => Promise<ReceiptAudit>;
  },
  debug?: ReceiptDebug,
): Promise<ReceiptProcessing> {
  if ((file.size || 0) > RECEIPT_MAX_BYTES) throw new Error('File exceeds 8 MB.');
  if (!RECEIPT_MIME_TYPES.includes(file.mime)) throw new Error('Unsupported receipt format.');
  if (file.mime === 'application/pdf')
    throw new Error('Choose a receipt photo. PDF scanning is not available on-device.');
  const document = await operations.recognize(file.uri).catch((error) => {
    debug?.('ocr:error', receiptError(error));
    throw error;
  });
  debug?.('ocr', document);
  const draft = parseReceiptText(document);
  debug?.('parser', draft);
  const audit: ReceiptAudit = await operations
    .classify(document, draft)
    .catch((error) => {
      debug?.('ai:error', receiptError(error));
      return { status: 'unavailable' as const, reason: 'Receipt AI failed. Review the details.' };
    });
  debug?.('validation', {
    highConfidenceOcr: clearDeviceReceipt(document, draft),
    financialAgreement: audit.extraction ? receiptReviewMatches(JSON.stringify(audit.extraction), draft) : false,
    category: audit.status,
    approved: audit.approved === true,
    reason: audit.reason,
  });
  return {
    result: applyReceiptAudit(
      audit.extraction ? extractedReceiptDraft(draft, audit.extraction) : draft,
      audit,
    ),
    recognizedText: document.lines.map((line) => line.text).join('\n'),
    engine: 'device',
    audit,
    needsReview:
      !clearDeviceReceipt(document, draft) ||
      (!!audit.extraction && !receiptReviewMatches(JSON.stringify(audit.extraction), draft)) ||
      audit.status !== 'classified' ||
      audit.approved !== true,
  };
}
