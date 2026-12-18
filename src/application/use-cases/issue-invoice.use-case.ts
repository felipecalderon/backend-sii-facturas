import {
  Invoice,
  InvoiceStatus
} from '../../domain/dte/entities/invoice.entity.js';
import { Issuer } from '../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../domain/dte/entities/receiver.entity.js';
import { InvoiceItem } from '../../domain/dte/entities/invoice-item.entity.js';
import { FolioRepository } from '../../domain/folio/ports/folio.repository.js';
import { CertificateRepository } from '../../domain/certificate/ports/certificate.repository.js';
import { TransmissionRepository } from '../../domain/dte/ports/invoice.repository.js';
import { StampInvoiceUseCase } from './stamp-invoice.use-case.js';
import { BuildDteXmlUseCase } from './build-dte-xml.use-case.js';
import { SignDteUseCase } from './sign-dte.use-case.js';
import { CreateEnvioDteUseCase } from './create-envio-dte.use-case.js';
import { SubmitEnvioDteUseCase } from './submit-envio-dte.use-case.js';
import { SiiEnvironment } from '../../domain/sii/values/sii-domain.types.js';
import { resolveCaratulaResolucion } from '../../domain/sii/values/certification-caratula.js';
import { NoActiveCertificateError } from '../../domain/certificate/errors/certificate-domain.error.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { TransmitPersistedInvoice } from './transmit-persisted-invoice.js';
import { verifySignedNote } from '../../infrastructure/xml/signed-dte-query-data.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import { configuredCafEnvironment } from '../../domain/folio/caf-environment.js';

export interface IssueInvoiceDto {
  tenantId: string;
  tipoDte?: number;
  fechaEmision?: Date;
  emisor: Issuer;
  receptor: Receiver;
  items: InvoiceItem[];
  tasaIva?: number;
  idempotencyKey?: string;
  environment?: SiiEnvironment;
  validateXsd?: boolean;
}

export interface IssueInvoiceResult {
  invoice: Invoice;
  folio: number;
  trackId: string;
  estado: InvoiceStatus;
  isDuplicate: boolean;
}

export class IssueInvoiceUseCase {
  constructor(
    private readonly folioRepository: FolioRepository,
    private readonly certificateRepository: CertificateRepository,
    private readonly invoiceRepository: TransmissionRepository,
    private readonly stampInvoiceUseCase: StampInvoiceUseCase,
    private readonly buildDteXmlUseCase: BuildDteXmlUseCase,
    private readonly signDteUseCase: SignDteUseCase,
    private readonly createEnvioDteUseCase: CreateEnvioDteUseCase,
    private readonly submitEnvioDteUseCase: SubmitEnvioDteUseCase
  ) {}

  public async execute(dto: IssueInvoiceDto): Promise<IssueInvoiceResult> {
    if (!dto.tenantId || dto.tenantId.trim().length === 0) {
      throw new FiscalValidationError(
        'El tenantId es obligatorio para emitir una factura'
      );
    }

    const env = dto.environment ?? configuredCafEnvironment();
    const tipoDte = TipoDte.of(dto.tipoDte ?? 33);
    if (!tipoDte.isFacturaElectronica() && !tipoDte.isFacturaExenta()) {
      throw new FiscalValidationError('La emisión de facturas admite únicamente DTE 33 y 34');
    }

    // Validar la resolución antes de asignar folio. En certificación se usa
    // la fecha de la empresa configurada en el emisor y nroResol=0;
    // en producción se exigen la fecha y el número configurados.
    const { fchResol, nroResol } = resolveCaratulaResolucion(
      env,
      dto.emisor
    );

    // 1. Control de idempotencia
    if (dto.idempotencyKey && dto.idempotencyKey.trim().length > 0) {
      const existing = await this.invoiceRepository.findByIdempotencyKey(
        dto.tenantId,
        dto.idempotencyKey.trim()
      );

      if (existing) {
        if (existing.tipoDte.code !== tipoDte.code) {
          throw new FiscalValidationError('La Idempotency-Key ya corresponde a otro tipo de DTE');
        }
        // Una repetición solo consulta. Ningún estado habilita otro envío automático.
        if (existing.environment && existing.environment !== env) {
          throw new FiscalValidationError('La clave pertenece a otro ambiente');
        }
        return {
          invoice: existing, folio: existing.folio!, trackId: existing.trackId ?? '',
          estado: existing.estado, isDuplicate: true
        };
      }
    }

    // 2. Crear borrador del DTE
    const invoice = Invoice.createDraft({
      tenantId: dto.tenantId,
      environment: env,
      tipoDte,
      fechaEmision: dto.fechaEmision ?? new Date(),
      emisor: dto.emisor,
      receptor: dto.receptor,
      items: dto.items,
      tasaIva: dto.tasaIva,
      idempotencyKey: dto.idempotencyKey?.trim()
    });

    return this.issueDraft(invoice, dto, env, fchResol, nroResol);
  }

  // Exclusivo del caso de uso de anulación, después de la reserva idempotente.
  public async issueCancellation(invoice: Invoice): Promise<IssueInvoiceResult> {
    const env = configuredCafEnvironment();
    if (!invoice.tipoDte.canCancel(invoice.referencia?.tpoDocRef) || invoice.referencia?.codRef !== 1 ||
        (invoice.tipoDte.code === 56 && env !== 'CERTIFICATION') ||
        invoice.environment !== env || invoice.estado !== InvoiceStatus.DRAFT) {
      throw new FiscalValidationError('Borrador de anulación inválido para este ambiente');
    }
    const { fchResol, nroResol } = resolveCaratulaResolucion(env, invoice.emisor);
    if (!await this.certificateRepository.findActiveCertificate(invoice.tenantId)) {
      throw new NoActiveCertificateError(invoice.tenantId);
    }
    return this.issueDraft(invoice, { tenantId: invoice.tenantId, validateXsd: true },
      env, fchResol, nroResol);
  }

  private async issueDraft(
    invoice: Invoice,
    dto: Pick<IssueInvoiceDto, 'tenantId' | 'validateXsd'>,
    env: SiiEnvironment,
    fchResol: string,
    nroResol: number
  ): Promise<IssueInvoiceResult> {
    // 3. Asignar folio atómicamente desde el CAF activo
    const allocation = await this.folioRepository.allocateNextFolio(
      dto.tenantId,
      invoice.tipoDte,
      env,
      invoice.emisor.rut.toCanonical()
    );
    invoice.assignFolio(allocation.folio);

    // 4. Timbrar el DTE (TED firmado con clave privada del CAF)
    await this.stampInvoiceUseCase.execute({
      tenantId: dto.tenantId,
      invoice,
      caf: allocation.caf,
      environment: env
    });

    // 5. Generar XML canónico del DTE y validar contra XSD
    await this.buildDteXmlUseCase.execute({
      tenantId: dto.tenantId,
      invoice,
      validateXsd: dto.validateXsd
    });

    // 6. Firmar digitalmente el DTE con certificado digital del tenant (XMLDSig)
    await this.signDteUseCase.execute({
      tenantId: dto.tenantId,
      invoice
    });

    if (invoice.tipoDte.code === 56) {
      await verifySignedNote(invoice.signedDteXml!, allocation.folio, 56);
    }

    // 7. Principio Fiscal No Negociable #4: Persistencia antes de transmisión
    invoice.markPersisted();
    await this.invoiceRepository.save(invoice);

    return new TransmitPersistedInvoice(
      this.invoiceRepository, this.certificateRepository,
      this.createEnvioDteUseCase, this.submitEnvioDteUseCase
    ).execute(invoice, { fchResol, nroResol });
  }
}
