import { Schema } from 'mongoose';
import type { CancellationRecord } from '../../../../domain/dte/ports/cancellation.repository.js';

export interface CancellationDocument extends CancellationRecord {
  _id: string;
}

// La identidad de la factura es el _id, único incluso antes de crear índices secundarios.
// La nota se localiza por tenant y clave. Su estado fiscal es la única fuente de aceptación.
export const CancellationSchema = new Schema<CancellationDocument>({
  _id: { type: String, required: true },
  tenantId: { type: String, required: true },
  environment: { type: String, enum: ['CERTIFICATION', 'PRODUCTION'], required: true },
  tipoDte: { type: Number, enum: [33, 34, 61], required: true },
  folio: { type: Number, required: true },
  idempotencyKey: { type: String, required: true },
  razonRef: { type: String, required: true, maxlength: 90 },
  reviewRequired: Boolean,
  folioNota: Number
}, { timestamps: true, collection: 'invoice_cancellations' });

CancellationSchema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true });
