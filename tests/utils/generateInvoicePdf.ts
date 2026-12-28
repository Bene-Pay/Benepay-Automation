import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { CLIENT, SUPPLIER } from './config.js';

export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface InvoicePdfOptions {
  invoiceNumber?: string;
  lineItemCount?: number;
  quantity?: number | number[];
  unitPrice?: number | number[];
  descriptionLength?: number;
  currency?: string;
  clientName?: string;
  supplierName?: string;
  outputDir?: string;
  compress?: boolean;
}

export function buildInvoiceLineItems(
  options: Pick<InvoicePdfOptions, 'lineItemCount' | 'quantity' | 'unitPrice' | 'descriptionLength'> = {}
): InvoiceLineItem[] {
  const count = options.lineItemCount ?? 1;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('Invoice line-item count must be a positive integer.');
  }

  const descriptionLength = options.descriptionLength;
  if (descriptionLength !== undefined &&
      (!Number.isInteger(descriptionLength) || descriptionLength < 1)) {
    throw new Error('Invoice description length must be a positive integer.');
  }

  return Array.from({ length: count }, (_unused, index) => {
    const rowNumber = String(index + 1).padStart(2, '0');
    const baseDescription = count === 1 && options.lineItemCount === undefined
      ? 'Goods/Services'
      : `Service line ${rowNumber}`;
    let description = baseDescription;
    if (descriptionLength !== undefined) {
      if (baseDescription.length > descriptionLength) {
        throw new Error(
          `Description length ${descriptionLength} is too short for line ${rowNumber}.`
        );
      }
      const filler = ' - standard service and maintenance';
      while (description.length < descriptionLength) {
        description += filler.slice(0, descriptionLength - description.length);
      }
    }
    const quantity = resolveLineValue(options.quantity, index, 2);
    const unitPrice = resolveLineValue(options.unitPrice, index, 100);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Quantity for line ${rowNumber} must be a positive number.`);
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error(`Unit price for line ${rowNumber} must be a non-negative number.`);
    }

    return {
      description,
      quantity,
      unitPrice: roundMoney(unitPrice),
      lineTotal: roundMoney(quantity * unitPrice),
    };
  });
}

export async function generateInvoicePdf(options: InvoicePdfOptions = {}) {
  const invoiceNumber = options.invoiceNumber || `INV-${randomUUID()}`;
  const lineItems = buildInvoiceLineItems(options);
  const invoicesDir = path.resolve(
    options.outputDir || path.join(process.cwd(), 'test-results', 'generated-invoices')
  );
  fs.mkdirSync(invoicesDir, { recursive: true });

  const safeInvoiceNumber = invoiceNumber.replace(/[^A-Za-z0-9._-]/g, '_');
  const filePath = path.join(
    invoicesDir,
    `${safeInvoiceNumber}-${randomUUID()}.pdf`
  );
  const currency = options.currency || 'GBP';
  const clientName = options.clientName || CLIENT;
  const supplierName = options.supplierName || SUPPLIER;
  const doc = new PDFDocument({
    margin: 40,
    compress: options.compress,
  });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  doc.fontSize(24).text('INVOICE', { align: 'center' });
  doc.moveDown(2);
  doc.fontSize(18).text('Invoice Information');
  doc.moveDown();
  doc.fontSize(12);
  doc.text(`Invoice Number: ${invoiceNumber}`);
  doc.text(`Currency: ${currency} - ${currencyName(currency)}`);
  const invoiceDate = new Date();
  const dueDate = new Date(invoiceDate);
  dueDate.setDate(dueDate.getDate() + 30);
  doc.text(`Invoice Date: ${formatDate(invoiceDate)}`);
  doc.text(`Due Date: ${formatDate(dueDate)}`);
  doc.text('Invoice Type: Credit Transfers');
  doc.moveDown();
  doc.text(`Client: ${clientName}`);
  doc.moveDown();
  doc.text(`Supplier: ${supplierName}`);
  doc.moveDown(2);
  doc.fontSize(18).text('Line Items');
  doc.moveDown();

  drawTableHeader(doc);
  for (const item of lineItems) {
    const rowHeight = 24;
    if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      drawTableHeader(doc);
    }

    const rowY = doc.y;
    doc.fontSize(9)
      .text(item.description, 50, rowY, { width: 240, height: rowHeight })
      .text(formatNumber(item.quantity), 300, rowY, { width: 60 })
      .text(item.unitPrice.toFixed(2), 380, rowY, { width: 80 })
      .text(item.lineTotal.toFixed(2), 480, rowY, { width: 70 });
    doc.moveTo(50, rowY + rowHeight - 3).lineTo(550, rowY + rowHeight - 3).stroke();
    doc.y = rowY + rowHeight;
  }

  const total = roundMoney(lineItems.reduce((sum, item) => sum + item.lineTotal, 0));
  doc.moveDown(2);
  doc.fontSize(12).text(`Invoice Total: ${currency} ${total.toFixed(2)}`, { align: 'right' });
  doc.moveDown(2);
  doc.fontSize(10).text(
    'This is a system generated invoice for automation testing.',
    { align: 'center' }
  );
  doc.end();

  await new Promise<void>((resolve, reject) => {
    stream.once('finish', resolve);
    stream.once('error', reject);
  });

  return { filePath, invoiceNumber };
}

function drawTableHeader(doc: PDFKit.PDFDocument): void {
  const headerY = doc.y;
  doc.fontSize(10)
    .text('Description', 50, headerY, { width: 240 })
    .text('Qty', 300, headerY, { width: 60 })
    .text('Unit Price', 380, headerY, { width: 80 })
    .text('Total', 480, headerY, { width: 70 });
  doc.moveTo(50, headerY + 18).lineTo(550, headerY + 18).stroke();
  doc.y = headerY + 22;
}

function resolveLineValue(value: number | number[] | undefined, index: number, fallback: number): number {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      throw new Error('Quantity and unit-price arrays must not be empty.');
    }
    return value[index % value.length];
  }
  return value ?? fallback;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatNumber(value: number): string {
  return String(value);
}

function formatDate(value: Date): string {
  const day = String(value.getDate()).padStart(2, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${value.getFullYear()}`;
}

function currencyName(currency: string): string {
  const names: Record<string, string> = {
    GBP: 'Pound Sterling',
    EUR: 'Euro',
    USD: 'US Dollar',
  };
  return names[currency.toUpperCase()] || currency;
}
