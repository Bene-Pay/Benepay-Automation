import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { buildInvoiceLineItems, generateInvoicePdf } from './generateInvoicePdf.js';

test('creates a two-page PDF containing all 31 expected service lines', async () => {
  const options = {
    lineItemCount: 31,
    quantity: 1,
    unitPrice: 10,
    descriptionLength: 48,
  };
  const expectedItems = buildInvoiceLineItems(options);
  const { filePath, invoiceNumber } = await generateInvoicePdf({
    ...options,
    invoiceNumber: 'LOCAL-INVOICE-PDF-VALIDATION',
    outputDir: path.resolve('test-results', 'invoice-pdf-validation'),
    compress: false,
  });

  const pdf = fs.readFileSync(filePath);
  const rawPdf = pdf.toString('latin1');
  const pdfText = decodePdfText(rawPdf);
  expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(invoiceNumber).toBe('LOCAL-INVOICE-PDF-VALIDATION');
  expect(expectedItems).toHaveLength(31);
  for (const item of expectedItems) {
    expect(pdfText, `Missing PDF text for ${item.description}`).toContain(item.description);
  }
  expect(rawPdf.match(/\/Type\s*\/Page\b/g) || []).toHaveLength(2);
  expect(pdfText).toContain('Invoice Total: GBP 310.00');
  const invoiceDateMatch = pdfText.match(/Invoice Date:\s*(\d{2}\/\d{2}\/\d{4})/);
  const dueDateMatch = pdfText.match(/Due Date:\s*(\d{2}\/\d{2}\/\d{4})/);
  if (!invoiceDateMatch || !dueDateMatch) {
    throw new Error('Generated PDF must contain invoice and due dates.');
  }
  const [day, month, year] = dueDateMatch[1].split('/').map(Number);
  const dueDate = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  expect(dueDate.getTime(), 'Generated invoice due date must be in the future.')
    .toBeGreaterThan(today.getTime());

  const defaultItems = buildInvoiceLineItems();
  expect(defaultItems).toEqual([
    { description: 'Goods/Services', quantity: 2, unitPrice: 100, lineTotal: 200 },
  ]);

  const defaultPdf = await generateInvoicePdf();
  const secondDefaultPdf = await generateInvoicePdf();
  expect(path.dirname(defaultPdf.filePath)).toBe(path.resolve('test-results', 'generated-invoices'));
  const defaultPdfBytes = fs.readFileSync(defaultPdf.filePath);
  expect(defaultPdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(fs.existsSync(secondDefaultPdf.filePath)).toBeTruthy();
  expect(defaultPdf.filePath).not.toBe(secondDefaultPdf.filePath);
});

function decodePdfText(rawPdf: string): string {
  return [...rawPdf.matchAll(/<([0-9a-f]+)>/gi)]
    .map((match) => Buffer.from(match[1], 'hex').toString('utf8'))
    .join('');
}
