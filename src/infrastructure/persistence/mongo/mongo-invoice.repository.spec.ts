import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MongoInvoiceRepository } from './mongo-invoice.repository.js';
import { Mongoose } from 'mongoose';
import { InvoiceSchema } from './schemas/invoice.schema.js';
import { CancellationSchema } from './schemas/cancellation.schema.js';
import {
  Invoice,
  InvoiceStatus
} from '../../../domain/dte/entities/invoice.entity.js';
import { Issuer } from '../../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../../domain/dte/entities/receiver.entity.js';
import { InvoiceItem } from '../../../domain/dte/entities/invoice-item.entity.js';
import { TipoDte } from '../../../domain/dte/values/dte-type.vo.js';
import { Rut } from '../../../domain/shared/rut.vo.js';
import { Money } from '../../../domain/shared/money.vo.js';

describe('MongoInvoiceRepository', () => {
  let mockModel: any;
  let repository: MongoInvoiceRepository;

  const validIssuer = Issuer.create({
    rut: Rut.of('76123456-0'),
    razonSocial: 'Emisor SpA',
    giro: 'Servicios',
    actividadEconomica: 620100,
    direccion: 'Calle 1',
    comuna: 'Santiago',
    fchResol: '2025-04-10',
    nroResol: 0
  });

  const validReceiver = Receiver.create({
    rut: Rut.of('55666777-2'),
    razonSocial: 'Receptor SA',
    giro: 'Comercio',
    direccion: 'Calle 2',
    comuna: 'Santiago'
  });

  const createInvoice = () => {
    const inv = Invoice.createDraft({
      tenantId: 'tenant-123',
      fechaEmision: new Date('2026-09-04'),
      emisor: validIssuer,
      receptor: validReceiver,
      items: [
        InvoiceItem.create({
          linea: 1,
          nombre: 'Producto 1',
          cantidad: Money.fromInteger(2),
          precioUnitario: Money.fromInteger(5000)
        })
      ],
      idempotencyKey: 'key-abc-123'
    });
    inv.assignFolio(42);
    inv.stampTed('<TED>test</TED>');
    inv.setDteXml('<DTE>test</DTE>');
    inv.sign('<DTE><Signature>test</Signature></DTE>');
    inv.markPersisted();
    return inv;
  };

  beforeEach(() => {
    mockModel = {
      findOneAndUpdate: vi.fn().mockResolvedValue({}),
      findOne: vi.fn(),
      create: vi.fn().mockResolvedValue({})
    };
    repository = new MongoInvoiceRepository(mockModel);
  });

  it('save() inserta PERSISTED sin sobrescribir otra emisión con la misma clave', async () => {
    const invoice = createInvoice();
    await repository.save(invoice);

    expect(mockModel.create).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-123', folio: 42, idempotencyKey: 'key-abc-123'
    }));
    expect(mockModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('condiciona cada escritura al dueño, etapa y XML exactos y falla si pierde el bloqueo', async () => {
    const source = createInvoice();
    source.markSubmitted('123');
    source.markAccepted();
    const note = Invoice.createCancellation(source, 'CERTIFICATION', 'nc', '2026-09-03', 'Anulación');
    note.assignFolio(9);
    note.stampTed('<TED>test</TED>');
    note.setDteXml('<DTE>test</DTE>');
    note.sign('<DTE><Signature>test</Signature></DTE>');
    note.markPersisted();
    const updatedAt = new Date();
    mockModel.updateOne = vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
    await repository.transition(note, 'a', {
      stage: 'PREPARING', recovery: { updatedAt, diagnosticXml: '<test/>' }
    });
    expect(mockModel.updateOne.mock.calls[0][0]).toMatchObject({
      tenantId: note.tenantId, environment: 'CERTIFICATION', tipoDte: 61, folio: 9,
      idempotencyKey: 'nc', updatedAt, trackId: null, estado: 'PERSISTED',
      signedDteXml: note.signedDteXml, envioDteXml: null, transmission: { $exists: false }
    });
    note.attachEnvioDte('<EnvioDTE/>');
    await repository.transition(note, 'a', { stage: 'READY' });
    expect(mockModel.updateOne.mock.calls[1][1].$set.envioDteXml).toBe(note.envioDteXml);
    await repository.transition(note, 'a', { stage: 'SENDING' });
    expect(mockModel.updateOne.mock.calls[2]).toMatchObject([
      { 'transmission.attemptId': 'a', 'transmission.stage': 'READY', envioDteXml: note.envioDteXml },
      { $set: { 'transmission.stage': 'SENDING', 'transmission.requiresReconciliation': true } },
      { upsert: false, writeConcern: { w: 'majority', j: true } }
    ]);
    mockModel.updateOne.mockResolvedValueOnce({ acknowledged: true, modifiedCount: 0 });
    await expect(repository.transition(note, 'b', { stage: 'SENDING' })).rejects.toThrow('bloqueada');
    await repository.transition(note, 'a', { stage: 'UNCERTAIN', reason: 'timeout' });
    expect(mockModel.updateOne.mock.calls[4][1].$set).toMatchObject({
      estado: 'UNKNOWN', 'transmission.stage': 'UNCERTAIN'
    });
  });

  it('valida en Mongoose aislado la cadena 33 → 61 → 56 y solo sincroniza el 56', async () => {
    const isolated = new Mongoose({ autoIndex: false, autoCreate: false });
    const documents = isolated.model('TestInvoice', InvoiceSchema);
    const operations = isolated.model('TestCancellation', CancellationSchema);
    const source = createInvoice();
    source.markSubmitted('0000033');
    source.markAccepted();
    const credit = Invoice.createCancellation(source, 'CERTIFICATION', 'nc', '2026-09-03', 'Anulación');
    credit.assignFolio(85);
    credit.stampTed('<TED>test</TED>');
    credit.setDteXml('<DTE>test</DTE>');
    credit.sign('<DTE><Signature>test</Signature></DTE>');
    credit.markPersisted();
    credit.markSubmitted('0000061');
    credit.markAccepted();
    const reason = 'Anulación total de nota de crédito';
    const debit = Invoice.createCancellation(credit, 'CERTIFICATION', 'nd', '2026-12-17', reason);
    debit.assignFolio(10);
    debit.stampTed('<TED>test</TED>');
    debit.setDteXml('<DTE>test</DTE>');
    debit.sign('<DTE><Signature>test</Signature></DTE>');
    debit.markPersisted();
    await repository.save(debit);
    const saved = new documents(mockModel.create.mock.calls[0][0]);
    await saved.validate();
    await new operations({
      _id: 'test', tenantId: source.tenantId, environment: 'CERTIFICATION',
      tipoDte: 61, folio: 85, idempotencyKey: 'nd', razonRef: reason
    }).validate();
    mockModel.findOne.mockReturnValue({ exec: vi.fn().mockResolvedValue(saved) });
    const restored = await repository.findByFolio(source.tenantId, TipoDte.of(56), 10);
    expect(restored?.referencia).toEqual(debit.referencia);
    expect(restored?.referencia?.tpoDocRef).toBe(61);
    restored!.markSubmitted('0000056');
    restored!.markAccepted();
    mockModel.updateOne = vi.fn();
    await repository.save(restored!);
    expect(mockModel.updateOne).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: source.tenantId, environment: 'CERTIFICATION', tipoDte: 56, folio: 10,
      trackId: '0000056', idempotencyKey: 'nd', estado: { $nin: ['ACCEPTED', 'REJECTED'] }
    }), { $set: { estado: 'ACCEPTED', glosaRechazo: undefined, observaciones: [] } });
    expect(isolated.connection.readyState).toBe(0);
  });

  it('conserva la referencia del 61 y el ambiente al rehidratar la nota', async () => {
    const original = createInvoice();
    original.markSubmitted('00001111');
    original.markAccepted();
    const note = Invoice.createCancellation(original, 'CERTIFICATION', 'nc-test', '2026-09-03', 'Anulación');
    note.assignFolio(8);
    note.stampTed('<TED>test</TED>');
    note.setDteXml('<DTE>test</DTE>');
    note.sign('<DTE><Signature>test</Signature></DTE>');
    note.markPersisted();
    await repository.save(note);
    const stored = mockModel.create.mock.calls[0][0];
    mockModel.findOne.mockReturnValue({ exec: vi.fn().mockResolvedValue(stored) });
    const result = await repository.findByIdempotencyKey('tenant-123', 'nc-test');
    expect(result?.referencia).toEqual(note.referencia);
    expect(result?.environment).toBe('CERTIFICATION');
    expect(result?.tipoDte.code).toBe(61);
    expect(result?.totales).toEqual(original.totales);
  });

  it('conserva la fecha de resolución y el número 0 al guardar y recuperar por idempotencia', async () => {
    await repository.save(createInvoice());
    const stored = mockModel.create.mock.calls[0][0];
    mockModel.findOne.mockReturnValue({
      exec: vi.fn().mockResolvedValue(stored)
    });

    const result = await repository.findByIdempotencyKey(
      'tenant-123',
      'key-abc-123'
    );

    expect(result).not.toBeNull();
    expect(result!.emisor.fchResol).toBe('2025-04-10');
    expect(result!.emisor.nroResol).toBe(0);
  });

  it('save() actualiza mediante findOneAndUpdate cuando no hay idempotencyKey pero sí folio', async () => {
    const invoice = Invoice.createDraft({
      tenantId: 'tenant-123',
      fechaEmision: new Date('2026-09-04'),
      emisor: validIssuer,
      receptor: validReceiver,
      items: [
        InvoiceItem.create({
          linea: 1,
          nombre: 'Producto 1',
          cantidad: Money.fromInteger(1),
          precioUnitario: Money.fromInteger(5000)
        })
      ]
    });
    invoice.assignFolio(99);

    await repository.save(invoice);

    expect(mockModel.findOneAndUpdate).toHaveBeenCalledWith(
      { tenantId: 'tenant-123', tipoDte: 33, folio: 99 },
      { $set: expect.objectContaining({ tenantId: 'tenant-123', folio: 99 }) },
      { upsert: true, returnDocument: 'after' }
    );
  });

  it('findByFolio() mapea correctamente un documento de MongoDB a la entidad de dominio', async () => {
    const mockDoc = {
      tenantId: 'tenant-123',
      tipoDte: 33,
      folio: 42,
      fechaEmision: new Date('2026-09-04'),
      emisor: {
        rut: '76123456-0',
        razonSocial: 'Emisor SpA',
        giro: 'Servicios',
        actividadEconomica: 620100,
        direccion: 'Calle 1',
        comuna: 'Santiago'
      },
      receptor: {
        rut: '55666777-2',
        razonSocial: 'Receptor SA',
        giro: 'Comercio',
        direccion: 'Calle 2',
        comuna: 'Santiago'
      },
      items: [
        {
          linea: 1,
          nombre: 'Producto 1',
          cantidad: '2.000000',
          precioUnitario: '5000.000000',
          esExento: false,
          currency: 'CLP'
        }
      ],
      totales: {
        montoNeto: '10000.000000',
        montoExento: '0.000000',
        tasaIva: 19,
        montoIva: '1900.000000',
        montoTotal: '11900.000000',
        currency: 'CLP'
      },
      estado: InvoiceStatus.SUBMITTED,
      idempotencyKey: 'key-abc-123',
      tedXml: '<TED>test</TED>',
      dteXml: '<DTE>test</DTE>',
      signedDteXml: '<DTE><Signature>test</Signature></DTE>',
      envioDteXml: '<EnvioDTE><SetDTE></SetDTE></EnvioDTE>',
      trackId: '123456789'
    };

    mockModel.findOne.mockReturnValue({
      exec: vi.fn().mockResolvedValue(mockDoc)
    });

    const result = await repository.findByFolio(
      'tenant-123',
      TipoDte.facturaElectronica(),
      42
    );

    expect(result).not.toBeNull();
    expect(result!.tenantId).toBe('tenant-123');
    expect(result!.folio).toBe(42);
    expect(result!.estado).toBe(InvoiceStatus.SUBMITTED);
    expect(result!.trackId).toBe('123456789');
    expect(result!.emisor.fchResol).toBeUndefined();
    expect(result!.emisor.nroResol).toBeUndefined();
    expect(result!.envioDteXml).toBe('<EnvioDTE><SetDTE></SetDTE></EnvioDTE>');
    expect(result!.totales.getNetoClp()).toBe(10000);
    expect(result!.totales.getIvaClp()).toBe(1900);
    expect(result!.totales.getTotalClp()).toBe(11900);
  });

  it('findByFolio() retorna null si el documento no existe', async () => {
    mockModel.findOne.mockReturnValue({
      exec: vi.fn().mockResolvedValue(null)
    });

    const result = await repository.findByFolio(
      'tenant-123',
      TipoDte.facturaElectronica(),
      999
    );

    expect(result).toBeNull();
  });
});
