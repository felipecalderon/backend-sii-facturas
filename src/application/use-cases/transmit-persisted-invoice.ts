import { randomUUID } from 'node:crypto';
import { Invoice, InvoiceStatus } from '../../domain/dte/entities/invoice.entity.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { TransmissionRepository } from '../../domain/dte/ports/invoice.repository.js';
import { CertificateRepository } from '../../domain/certificate/ports/certificate.repository.js';
import { NoActiveCertificateError } from '../../domain/certificate/errors/certificate-domain.error.js';
import { SiiSubmissionError } from '../../domain/sii/errors/sii-domain.error.js';
import { CreateEnvioDteUseCase } from './create-envio-dte.use-case.js';
import { SubmitEnvioDteUseCase } from './submit-envio-dte.use-case.js';
import { findNonLatin1CodePoint } from '../../infrastructure/xml/xml-encoding.js';
import { findXmlFragments } from '../../infrastructure/xml/xml-fragments.js';

export class TransmitPersistedInvoice {
  constructor(
    private readonly invoices: TransmissionRepository,
    private readonly certificates: CertificateRepository,
    private readonly create: CreateEnvioDteUseCase,
    private readonly submit: SubmitEnvioDteUseCase
  ) {}

  async execute(
    invoice: Invoice, resolution: { fchResol: string; nroResol: number },
    recovery?: { updatedAt: Date; diagnosticXml: string }
  ) {
    const { tenantId, environment, signedDteXml, folio } = invoice;
    if (invoice.estado !== InvoiceStatus.PERSISTED || !environment || !folio ||
        !signedDteXml || invoice.trackId != null || invoice.envioDteXml != null ||
        invoice.transmissionStage || (recovery && environment !== 'CERTIFICATION')) {
      throw new FiscalValidationError('El documento no está disponible para transmisión');
    }
    const certificate = await this.certificates.findActiveCertificate(tenantId);
    if (!certificate) throw new NoActiveCertificateError(tenantId);
    const rutSender = certificate.rutTitular;
    const attemptId = randomUUID();
    const transition = this.invoices.transition.bind(this.invoices, invoice, attemptId);
    await transition({ stage: 'PREPARING', recovery });
    const { envioDteXml } = await this.create.execute({
      tenantId, invoices: [invoice], rutEnvia: rutSender.toCanonical(),
      ...resolution, environment, validateXsd: true
    });
    const [inner, extra] = findXmlFragments(envioDteXml, 'EnvioDTE/SetDTE/DTE');
    const [source] = findXmlFragments(signedDteXml, 'DTE');
    if (!inner || extra || !source || findNonLatin1CodePoint(envioDteXml) !== undefined ||
        envioDteXml.slice(inner.start, inner.end) !== signedDteXml.slice(source.start, source.end)) {
      throw new FiscalValidationError('El sobre no conserva literalmente el DTE firmado ISO-8859-1');
    }
    invoice.attachEnvioDte(envioDteXml);
    await transition({ stage: 'READY' });

    let started = false;
    let result;
    try {
      result = await this.submit.execute({
        tenantId, invoices: [invoice], envioDteXml, rutSender, environment,
        beforeSend: async () => {
          await transition({ stage: 'SENDING' });
          started = true;
        }
      });
    } catch (error) {
      if (started) {
        if (invoice.estado as InvoiceStatus !== InvoiceStatus.UNKNOWN) invoice.markUnknown();
        await transition({
          stage: 'UNCERTAIN',
          rawResponse: error instanceof SiiSubmissionError ? error.rawResponse : undefined,
          reason: error instanceof Error ? error.name : 'Error'
        });
      }
      throw error;
    }
    // Si esta escritura falla, SENDING ya exige reconciliación. Nunca repetir el POST.
    await transition({ stage: 'SUBMITTED', trackId: result.trackId, rawResponse: result.rawResponse });
    return { invoice, folio, trackId: result.trackId, estado: invoice.estado, isDuplicate: false };
  }
}
