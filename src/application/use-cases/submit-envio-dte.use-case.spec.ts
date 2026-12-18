import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SubmitEnvioDteUseCase } from './submit-envio-dte.use-case.js';
import { AuthenticateSiiUseCase } from './authenticate-sii.use-case.js';
import { SiiGateway } from '../../domain/sii/ports/sii-gateway.port.js';
import {
  Invoice,
  InvoiceStatus
} from '../../domain/dte/entities/invoice.entity.js';
import { Issuer } from '../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../domain/dte/entities/receiver.entity.js';
import { InvoiceItem } from '../../domain/dte/entities/invoice-item.entity.js';
import { Rut } from '../../domain/shared/rut.vo.js';
import { Money } from '../../domain/shared/money.vo.js';
import { TenantMismatchError } from '../../domain/folio/errors/folio-domain.error.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { SiiConnectionError } from '../../domain/sii/errors/sii-domain.error.js';
import { DteSigner } from '../../infrastructure/crypto/dte-signer.js';
import { EnvioDteBuilder } from '../../infrastructure/xml/envio-dte-builder.js';
import { XsdValidator } from '../../infrastructure/xml/xsd-validator.js';

describe('SubmitEnvioDteUseCase', () => {
  let mockAuthUseCase: AuthenticateSiiUseCase;
  let mockSiiGateway: SiiGateway;
  const dteFragment = '<DTE><Documento ID="F55T33"></Documento></DTE>';
  const validEnvioDteXml = `<EnvioDTE><SetDTE>${dteFragment}</SetDTE></EnvioDTE>`;

  const getSignedInvoice = (
    tenantId = 'tenant-submit',
    folio = 55
  ): Invoice => {
    const inv = Invoice.createDraft({
      tenantId,
      fechaEmision: new Date('2026-09-03'),
      emisor: Issuer.create({
        rut: Rut.of('76123456-0'),
        razonSocial: 'Emisor SpA',
        giro: 'Servicios',
        actividadEconomica: 620100,
        direccion: 'Av 1',
        comuna: 'Santiago'
      }),
      receptor: Receiver.create({
        rut: Rut.of('6-K'),
        razonSocial: 'Receptor SA',
        giro: 'Comercio',
        direccion: 'Calle 2',
        comuna: 'Santiago'
      }),
      items: [
        InvoiceItem.create({
          linea: 1,
          nombre: 'Licencia',
          cantidad: Money.fromInteger(1),
          precioUnitario: Money.fromInteger(10000)
        })
      ]
    });

    inv.assignFolio(folio);
    inv.stampTed('<TED version="1.0"><DD></DD></TED>');
    inv.setDteXml(
      '<DTE version="1.0"><Documento ID="F55T33"></Documento></DTE>'
    );
    inv.sign(
      '<DTE version="1.0"><Documento ID="F55T33"></Documento><Signature></Signature></DTE>'
    );
    inv.markPersisted();
    return inv;
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(XsdValidator, 'validateEnvioDte').mockResolvedValue({
      isValid: true,
      errors: []
    });
    vi.spyOn(DteSigner, 'verify').mockReturnValue(true);
    vi.spyOn(EnvioDteBuilder, 'verify').mockReturnValue(true);

    mockAuthUseCase = {
      execute: vi.fn().mockResolvedValue({
        token: 'MOCK_TOKEN_1234',
        environment: 'CERTIFICATION'
      })
    } as any;

    mockSiiGateway = {
      getSeed: vi.fn(),
      getToken: vi.fn(),
      sendDte: vi.fn().mockResolvedValue({
        trackId: '1029384756',
        status: '0'
      }),
      querySendStatus: vi.fn()
    };
  });

  it('debe autenticar, enviar EnvioDTE y transicionar las facturas a SUBMITTED con su trackId', async () => {
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    const result = await useCase.execute({
      tenantId: 'tenant-submit',
      invoices: [invoice],
      envioDteXml: validEnvioDteXml,
      beforeSend: vi.fn(),
      rutSender: Rut.of('15123456-9'),
      environment: 'CERTIFICATION'
    });

    expect(result.trackId).toBe('1029384756');
    expect(result.environment).toBe('CERTIFICATION');
    expect(invoice.estado).toBe(InvoiceStatus.SUBMITTED);
    expect(invoice.trackId).toBe('1029384756');

    expect(mockAuthUseCase.execute).toHaveBeenCalledWith({
      tenantId: 'tenant-submit',
      environment: 'CERTIFICATION'
    });
    expect(mockSiiGateway.sendDte).toHaveBeenCalledTimes(1);
    expect(XsdValidator.validateEnvioDte).toHaveBeenCalledWith(
      validEnvioDteXml
    );
    expect(DteSigner.verify).toHaveBeenCalledWith(dteFragment, 'F55T33');
    expect(EnvioDteBuilder.verify).toHaveBeenCalledWith(validEnvioDteXml);
    expect(mockSiiGateway.sendDte).toHaveBeenCalledWith(
      expect.objectContaining({ dteReferenceIds: ['F55T33'] })
    );
  });

  it('debe bloquear el envío si falla la validación XSD', async () => {
    vi.mocked(XsdValidator.validateEnvioDte).mockResolvedValue({
      isValid: false,
      errors: ['XML malformado']
    });
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [invoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(FiscalValidationError);

    expect(mockAuthUseCase.execute).not.toHaveBeenCalled();
    expect(mockSiiGateway.sendDte).not.toHaveBeenCalled();
  });

  it('debe bloquear el envío si una firma DTE no coincide con su folio', async () => {
    vi.mocked(DteSigner.verify).mockReturnValue(false);
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [invoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(FiscalValidationError);

    expect(DteSigner.verify).toHaveBeenCalledWith(dteFragment, 'F55T33');
    expect(mockAuthUseCase.execute).not.toHaveBeenCalled();
    expect(mockSiiGateway.sendDte).not.toHaveBeenCalled();
  });

  it('debe bloquear el envío si la firma del SetDTE no es válida', async () => {
    vi.mocked(EnvioDteBuilder.verify).mockReturnValue(false);
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [invoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(FiscalValidationError);

    expect(mockAuthUseCase.execute).not.toHaveBeenCalled();
    expect(mockSiiGateway.sendDte).not.toHaveBeenCalled();
  });

  it('debe rechazar discrepancias entre cantidad de DTE y facturas', async () => {
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [invoice],
        envioDteXml: '<EnvioDTE><SetDTE></SetDTE></EnvioDTE>',
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(FiscalValidationError);

    expect(mockAuthUseCase.execute).not.toHaveBeenCalled();
    expect(mockSiiGateway.sendDte).not.toHaveBeenCalled();
  });

  it('debe rechazar facturas con tenantId incongruente', async () => {
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'otro-tenant',
        invoices: [invoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(TenantMismatchError);
  });

  it('debe rechazar facturas que no estén en estado PERSISTED', async () => {
    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const draftInvoice = Invoice.createDraft({
      tenantId: 'tenant-submit',
      fechaEmision: new Date('2026-09-03'),
      emisor: Issuer.create({
        rut: Rut.of('76123456-0'),
        razonSocial: 'Emisor',
        giro: 'Giro',
        actividadEconomica: 620100,
        direccion: 'Dir',
        comuna: 'Comuna'
      }),
      receptor: Receiver.create({
        rut: Rut.of('6-K'),
        razonSocial: 'Recep',
        giro: 'Giro',
        direccion: 'Dir',
        comuna: 'Comuna'
      }),
      items: [
        InvoiceItem.create({
          linea: 1,
          nombre: 'Item',
          cantidad: Money.fromInteger(1),
          precioUnitario: Money.fromInteger(1000)
        })
      ]
    });

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [draftInvoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(FiscalValidationError);
  });

  it('debe aplicar la regla de incertidumbre transicionando a UNKNOWN ante SiiConnectionError', async () => {
    vi.mocked(mockSiiGateway.sendDte).mockRejectedValue(
      new SiiConnectionError('Timeout de socket con maullin.sii.cl')
    );

    const useCase = new SubmitEnvioDteUseCase(mockAuthUseCase, mockSiiGateway);
    const invoice = getSignedInvoice('tenant-submit', 55);

    await expect(
      useCase.execute({
        tenantId: 'tenant-submit',
        invoices: [invoice],
        envioDteXml: validEnvioDteXml,
        beforeSend: vi.fn(),
        rutSender: Rut.of('15123456-9')
      })
    ).rejects.toThrow(SiiConnectionError);

    // Comprobación de regla de incertidumbre
    expect(invoice.estado).toBe(InvoiceStatus.UNKNOWN);
    expect(invoice.glosaRechazo).toContain('Timeout de socket');
  });
});
