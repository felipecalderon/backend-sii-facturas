import { Invoice, InvoiceStatus } from '../entities/invoice.entity.js';
import { TipoDte } from '../values/dte-type.vo.js';

export interface FindInvoicesFilters {
  tenantId: string;
  tipoDte?: TipoDte;
  estado?: InvoiceStatus;
  desde?: Date;
  hasta?: Date;
  page?: number;
  limit?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
}

export type TransmissionStep =
  | { stage: 'PREPARING'; recovery?: { updatedAt: Date; diagnosticXml: string } }
  | { stage: 'READY' }
  | { stage: 'SENDING' }
  | { stage: 'SUBMITTED'; trackId: string; rawResponse?: string }
  | { stage: 'UNCERTAIN'; rawResponse?: string; reason: string };

export interface TransmissionRepository extends InvoiceRepository {
  transition(invoice: Invoice, attemptId: string, step: TransmissionStep): Promise<void>;
}

export interface InvoiceRepository {
  save(invoice: Invoice): Promise<void>;
  findByFolio(
    tenantId: string,
    tipoDte: TipoDte,
    folio: number
  ): Promise<Invoice | null>;
  findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<Invoice | null>;
  findMany(filters: FindInvoicesFilters): Promise<PaginatedResult<Invoice>>;
}

export const INVOICE_REPOSITORY_TOKEN = 'INVOICE_REPOSITORY';
