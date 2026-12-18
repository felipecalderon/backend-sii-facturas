import { createHash } from 'node:crypto';
import { create } from 'xmlbuilder2';
import { InvoiceStatus } from '../../domain/dte/entities/invoice.entity.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { CancellationRepository } from '../../domain/dte/ports/cancellation.repository.js';
import { InvoiceRepository } from '../../domain/dte/ports/invoice.repository.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import { cafKeyPattern } from '../../domain/folio/caf-environment.js';
import { resolveCaratulaResolucion } from '../../domain/sii/values/certification-caratula.js';
import { verifyExemptCancellation } from '../../infrastructure/xml/signed-dte-query-data.js';
import { QueryDteStatusUseCase } from './query-dte-status.use-case.js';
import { TransmitPersistedInvoice } from './transmit-persisted-invoice.js';

interface RecoveryRequest {
  tenantId: string;
  folio: number;
  originalFolio: number;
  originalTrackId: string;
  idempotencyKey: string;
  sha256: string;
  updatedAt: Date;
  expectedTotal: number;
  historyChecked: true;
}

// Operación interna explícita. Nunca se invoca al repetir la clave del POST de anulación.
export class RecoverExemptCancellationUseCase {
  constructor(
    private readonly invoices: InvoiceRepository,
    private readonly cancellations: Pick<CancellationRepository, 'find'>,
    private readonly diagnostic: Pick<QueryDteStatusUseCase, 'execute'>,
    private readonly transmitter: TransmitPersistedInvoice
  ) {}

  private async snapshot(request: RecoveryRequest) {
    const { tenantId, folio, originalFolio, idempotencyKey } = request;
    const environment = 'CERTIFICATION';
    if (process.env.SII_ENVIRONMENT !== environment || request.historyChecked !== true) {
      throw new FiscalValidationError('Recuperación exclusiva de certificación con historial revisado');
    }
    const [note, original, record] = await Promise.all([
      this.invoices.findByFolio(tenantId, TipoDte.of(61), folio),
      this.invoices.findByFolio(tenantId, TipoDte.of(34), originalFolio),
      this.cancellations.find({ tenantId, environment, tipoDte: 34, folio: originalFolio })
    ]);
    if (!note || !original || !record || note.tenantId !== tenantId || original.tenantId !== tenantId ||
        note.environment !== environment || note.tipoDte.code !== 61 || note.folio !== folio ||
        !idempotencyKey || note.idempotencyKey !== idempotencyKey || note.estado !== InvoiceStatus.PERSISTED ||
        note.transmissionStage != null || note.trackId != null || note.envioDteXml != null ||
        note.updatedAt?.getTime() !== request.updatedAt.getTime() || !note.signedDteXml ||
        createHash('sha256').update(note.signedDteXml, 'latin1').digest('hex') !== request.sha256 ||
        record.tenantId !== tenantId || record.environment !== environment || record.tipoDte !== 34 ||
        record.folio !== originalFolio || record.idempotencyKey !== idempotencyKey ||
        record.razonRef !== note.referencia?.razonRef || record.reviewRequired ||
        (record.folioNota != null && record.folioNota !== folio) ||
        original.estado !== InvoiceStatus.ACCEPTED || original.folio !== originalFolio ||
        !original.trackId || original.trackId !== request.originalTrackId ||
        original.totales.getTotalClp() !== request.expectedTotal ||
        (original.environment != null && original.environment !== environment) ||
        !cafKeyPattern(environment).test(original.signedDteXml ?? '')) {
      throw new FiscalValidationError('La operación guardada no coincide con la recuperación autorizada');
    }
    await verifyExemptCancellation(note, original);
    return note;
  }

  async execute(request: RecoveryRequest) {
    const note = await this.snapshot(request);
    const diagnostic = await this.diagnostic.execute({
      tenantId: request.tenantId, environment: 'CERTIFICATION', tipoDte: 61,
      folio: request.folio, signedDteXml: note.signedDteXml
    });
    const root = create(diagnostic.rawResponse).root();
    const values = (name: string) => root.filter(({ node }) =>
      'localName' in node && node.localName === name, false, true
    ).map(x => x.node.textContent?.trim());
    if (!diagnostic.RESP_HDR || !diagnostic.RESP_BODY || diagnostic.ESTADO !== 'FAU' ||
        diagnostic.RECIBIDO !== 'NO' || diagnostic.TRACKID !== null ||
        values('TRACKID').length || values('RECIBIDO').join() !== 'NO' ||
        values('ESTADO').sort().join() !== '0,FAU') {
      throw new FiscalValidationError('Consulta previa incompatible con la recuperación. No transmitir');
    }
    const current = await this.snapshot(request);
    const resolution = resolveCaratulaResolucion('CERTIFICATION', current.emisor);
    return this.transmitter.execute(current, resolution, {
      updatedAt: request.updatedAt, diagnosticXml: diagnostic.rawResponse
    });
  }
}
