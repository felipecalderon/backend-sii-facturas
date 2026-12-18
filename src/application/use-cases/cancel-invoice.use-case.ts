import { Invoice, InvoiceStatus } from '../../domain/dte/entities/invoice.entity.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import {
  CancellationConflictError, CancellationNotFoundError, FiscalValidationError
} from '../../domain/dte/errors/fiscal-domain.error.js';
import type {
  CancellationRecord, CancellationRepository, CancellationRequest, CancellationSource
} from '../../domain/dte/ports/cancellation.repository.js';
import type { InvoiceRepository } from '../../domain/dte/ports/invoice.repository.js';
import { cafKeyPattern, configuredCafEnvironment } from '../../domain/folio/caf-environment.js';
import { NoActiveCafError, FoliosExhaustedError } from '../../domain/folio/errors/folio-domain.error.js';
import { NoActiveCertificateError } from '../../domain/certificate/errors/certificate-domain.error.js';
import { readCancellationDate } from '../../infrastructure/xml/signed-dte-query-data.js';
import { readCreditNoteForCancellation } from '../../infrastructure/xml/signed-credit-note.js';
import { formatSiiDate } from '../../infrastructure/xml/sii-timestamps.js';
import { findNonLatin1CodePoint } from '../../infrastructure/xml/xml-encoding.js';
import type { IssueInvoiceUseCase } from './issue-invoice.use-case.js';

export const DEBIT_REASON = 'Anulación total de nota de crédito';

export function validateDebitDate(fchRef: string, date: Date) {
  const issued = formatSiiDate(date);
  const month = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  if (issued < fchRef || month(issued) - month(fchRef) > 1) {
    throw new FiscalValidationError('La fecha del 56 debe estar en el período de la nota 61 o en el siguiente');
  }
}

export class CancelInvoiceUseCase {
  constructor(
    private readonly invoices: InvoiceRepository,
    private readonly cancellations: CancellationRepository,
    private readonly issuer: Pick<IssueInvoiceUseCase, 'issueCancellation'>
  ) {}

  private validateSource(source: CancellationSource): void {
    if (!source.tenantId?.trim() || ![33, 34, 61].includes(source.tipoDte) ||
        (source.tipoDte === 61 && source.environment !== 'CERTIFICATION') ||
        !Number.isSafeInteger(source.folio) || source.folio <= 0 ||
        source.environment !== configuredCafEnvironment()) {
      throw new FiscalValidationError('Se requiere tenant, tipo 33, 34 o 61, folio positivo y ambiente válido');
    }
  }

  public async execute(input: CancellationRequest) {
    this.validateSource(input);
    const request = { ...input, idempotencyKey: input.idempotencyKey?.trim(), razonRef: input.razonRef?.trim() };
    if (request.tipoDte === 61) {
      if (request.razonRef && request.razonRef !== DEBIT_REASON) {
        throw new FiscalValidationError('La anulación del 61 tiene una razón fija');
      }
      request.razonRef = DEBIT_REASON;
    }
    if (!request.idempotencyKey || !request.razonRef || request.razonRef.length > 90 ||
        findNonLatin1CodePoint(request.razonRef) !== undefined ||
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(request.razonRef)) {
      throw new FiscalValidationError('Se requiere Idempotency-Key y una razón válida de hasta 90 caracteres ISO-8859-1');
    }
    const { tenantId, tipoDte, folio, environment, idempotencyKey, razonRef } = request;
    const existing = await this.cancellations.find(request);
    if (existing) return this.replay(request, existing);

    const original = await this.invoices.findByFolio(tenantId, TipoDte.of(tipoDte), folio);
    if (!original || original.tenantId !== tenantId || original.tipoDte.code !== tipoDte ||
        original.folio !== folio || (original.environment && original.environment !== environment) ||
        (tipoDte === 61 && original.environment !== environment) ||
        !cafKeyPattern(environment).test(original.signedDteXml ?? '')) {
      throw new CancellationNotFoundError('Documento original no encontrado en este ambiente');
    }
    if (original.estado !== InvoiceStatus.ACCEPTED) {
      throw new CancellationConflictError('Se requiere una factura o nota de crédito aceptada por el SII');
    }
    const { source, fchRef } = tipoDte === 61
      ? await readCreditNoteForCancellation(original)
      : { source: original, fchRef: readCancellationDate(original) };
    const note = Invoice.createCancellation(source, environment, idempotencyKey, fchRef, razonRef);
    if (tipoDte === 61) validateDebitDate(fchRef, note.fechaEmision);
    if (await this.invoices.findByIdempotencyKey(tenantId, idempotencyKey)) {
      return this.replay(request, await this.cancellations.find(request));
    }
    // La inserción única precede al incremento del CAF, incluso con varias instancias de Nest.
    if (!await this.cancellations.tryStart(request)) {
      return this.replay(request, await this.cancellations.find(request));
    }
    try {
      const result = await this.issuer.issueCancellation(note);
      return { ...await this.describe(request, result.invoice, original), isDuplicate: false };
    } catch (error) {
      // Solo liberar si sabemos que no hubo incremento. Nunca retransmitir ante incertidumbre.
      if (!note.folio && (error instanceof NoActiveCafError || error instanceof FoliosExhaustedError ||
          error instanceof NoActiveCertificateError || error instanceof FiscalValidationError)) {
        await this.cancellations.release(request);
      } else {
        await this.cancellations.flagForReview(request, note.folio);
      }
      throw error;
    }
  }

  public async status(source: CancellationSource) {
    this.validateSource(source);
    const record = await this.cancellations.find(source);
    if (!record) throw new CancellationNotFoundError('El documento no tiene una solicitud de anulación');
    return this.readStatus(record);
  }

  private async replay(request: CancellationRequest, record: CancellationRecord | null) {
    if (!record || record.idempotencyKey !== request.idempotencyKey ||
        record.razonRef !== request.razonRef) {
      throw new CancellationConflictError('Ya existe una anulación para este documento o la clave identifica otra operación');
    }
    return { ...await this.readStatus(record), isDuplicate: true };
  }

  private async relatedNote(record: CancellationRecord) {
    const note = await this.invoices.findByIdempotencyKey(record.tenantId, record.idempotencyKey);
    if (note && (note.tenantId !== record.tenantId || note.environment !== record.environment ||
        !note.tipoDte.canCancel(record.tipoDte) || note.referencia?.tpoDocRef !== record.tipoDte ||
        (record.folioNota !== undefined && record.folioNota !== note.folio) ||
        note.referencia.folioRef !== record.folio || note.referencia.codRef !== 1)) {
      throw new CancellationConflictError('La nota guardada no corresponde a esta anulación');
    }
    return note;
  }

  private async readStatus(record: CancellationRecord) {
    const source = await this.invoices.findByFolio(record.tenantId, TipoDte.of(record.tipoDte), record.folio);
    if (!source || source.tenantId !== record.tenantId || source.folio !== record.folio ||
        source.tipoDte.code !== record.tipoDte || (source.environment && source.environment !== record.environment) ||
        !cafKeyPattern(record.environment).test(source.signedDteXml ?? '')) {
      throw new CancellationConflictError('El origen no corresponde a la anulación');
    }
    return this.describe(record, await this.relatedNote(record), source);
  }

  private async describe(record: CancellationRecord, note: Invoice | null, source: Invoice) {
    const debitRequest = record.tipoDte === 61;
    const credit = debitRequest ? source : note;
    const debitRecord = debitRequest ? record : credit?.folio && credit.estado === InvoiceStatus.ACCEPTED
      ? await this.cancellations.find({
          tenantId: record.tenantId, environment: record.environment, tipoDte: 61, folio: credit.folio
        }) : null;
    const debit = debitRequest ? note : debitRecord ? await this.relatedNote(debitRecord) : null;
    const reversed = debit?.estado === InvoiceStatus.ACCEPTED;
    const estadoAnulacion = !debitRequest && reversed ? 'REVERSED'
      : note?.estado === InvoiceStatus.ACCEPTED ? 'CANCELLED'
      : note?.estado === InvoiceStatus.REJECTED ? 'REJECTED' : 'PENDING';
    const summary = (doc: Invoice | null, tipoDte: number, fallback?: number) => ({
      tipoDte, folio: doc?.folio ?? fallback, estado: doc?.estado, trackId: doc?.trackId
    });
    return {
      tenantId: record.tenantId,
      environment: record.environment,
      original: { tipoDte: record.tipoDte, folio: record.folio },
      estadoAnulacion,
      estadoComercialFactura: credit?.estado === InvoiceStatus.ACCEPTED && !reversed ? 'CANCELLED' : 'ACTIVE',
      factura: debitRequest
        ? { tipoDte: source.referencia?.tpoDocRef, folio: source.referencia?.folioRef }
        : { tipoDte: record.tipoDte, folio: record.folio },
      requiereRevision: [credit, debit].some(doc => doc?.estado === InvoiceStatus.UNKNOWN ||
        doc?.transmissionStage === 'SENDING' || doc?.transmissionStage === 'UNCERTAIN') ||
        (estadoAnulacion === 'PENDING' && !!record.reviewRequired) ||
        (!!debitRecord?.reviewRequired && !reversed && debit?.estado !== InvoiceStatus.REJECTED),
      notaCredito: summary(credit, 61, debitRequest ? undefined : record.folioNota),
      notaDebito: debitRecord ? summary(debit, 56, debitRecord.folioNota) : undefined
    };
  }
}
