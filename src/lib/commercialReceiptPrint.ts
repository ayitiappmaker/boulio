import {
  getCommercialReceiptProductLabel,
  type CommercialReceipt,
} from './commercialReceipt';

export type ReceiptPaperWidth = 58 | 80;

type ReceiptPrintLabels = {
  title: string;
  reference: string;
  date: string;
  operator: string;
  product: string;
  recipient: string;
  status: string;
  completed: string;
  total: string;
};

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] ?? char);
}

export function printCommercialReceipt(
  receipt: CommercialReceipt,
  width: ReceiptPaperWidth,
  labels: ReceiptPrintLabels,
  locale: string,
): void {
  if (typeof window === 'undefined' || receipt.status !== 'completed') {
    throw new Error('RECEIPT_PRINT_UNAVAILABLE');
  }

  const paperWidth = width === 80 ? 80 : 58;
  const printableWidth = paperWidth === 80 ? 72 : 48;

  const fields = [
    [labels.reference, receipt.transaction_reference],
    [labels.date, new Date(receipt.completed_at).toLocaleString(locale)],
    [labels.operator, receipt.carrier],
    [labels.product, getCommercialReceiptProductLabel(receipt, locale)],
    [labels.recipient, receipt.recipient_phone],
    [labels.status, labels.completed],
  ];

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${escapeHtml(labels.title)} ${escapeHtml(receipt.transaction_reference)}</title>
<style>
  @page { margin: 0; }
  * { box-sizing: border-box; }
  body {
    margin: 0 auto;
    width: ${printableWidth}mm;
    padding: 2mm;
    color: #000;
    background: #fff;
    font-family: Arial, sans-serif;
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  h1 { font-size: 16px; margin: 4px 0; }
  header { text-align: center; padding-bottom: 10px; }
  .field { padding: 5px 0; }
  .label { font-size: 10px; }
  .value { font-weight: bold; }
  .total {
    border-top: 1px dashed #000;
    margin-top: 10px;
    padding: 10px 0;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    font-weight: bold;
  }
  .amount { font-size: inherit; font-weight: inherit; }
  hr { border: 0; border-top: 1px dashed #000; }
  @media print {
    body { margin: 0 auto; }
  }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(receipt.business_name)}</h1>
  ${escapeHtml(labels.title)}
</header>
<hr>
${fields.map(([label, value]) => `
<div class="field">
  <div class="label">${escapeHtml(label)}</div>
  <div class="value">${escapeHtml(value)}</div>
</div>`).join('')}
<div class="total">
  ${escapeHtml(labels.total)}
  <div class="amount">
    ${escapeHtml(receipt.currency)}
    ${escapeHtml(receipt.selling_amount.toFixed(2))}
  </div>
</div>
</body>
</html>`;

  const printWindow = window.open(
    '',
    '_blank',
    'width=420,height=640',
  );

  if (!printWindow) {
    throw new Error('RECEIPT_PRINT_WINDOW_BLOCKED');
  }

  printWindow.opener = null;
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}
