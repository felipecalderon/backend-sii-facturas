import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Invoice, InvoiceStatus } from '../../domain/dte/entities/invoice.entity.js';
import { InvoiceItem } from '../../domain/dte/entities/invoice-item.entity.js';
import { Issuer } from '../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../domain/dte/entities/receiver.entity.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import { Rut } from '../../domain/shared/rut.vo.js';
import { Money } from '../../domain/shared/money.vo.js';
import { Caf } from '../../domain/folio/entities/caf.entity.js';
import { NoActiveCafError } from '../../domain/folio/errors/folio-domain.error.js';
import { SiiConnectionError } from '../../domain/sii/errors/sii-domain.error.js';
import type { SiiGateway } from '../../domain/sii/ports/sii-gateway.port.js';
import type { CancellationRecord, CancellationRepository } from '../../domain/dte/ports/cancellation.repository.js';
import type { TransmissionRepository } from '../../domain/dte/ports/invoice.repository.js';
import { RecoverExemptCancellationUseCase } from './recover-exempt-cancellation.use-case.js';
import { TransmitPersistedInvoice } from './transmit-persisted-invoice.js';
import { DigitalCertificate } from '../../domain/certificate/values/digital-certificate.vo.js';
import { createEphemeralCertificate } from '../../infrastructure/crypto/test-cert-helper.js';
import { TedSigner } from '../../infrastructure/crypto/ted-signer.js';
import { EnvioDteBuilder } from '../../infrastructure/xml/envio-dte-builder.js';
import { XsdValidator } from '../../infrastructure/xml/xsd-validator.js';
import { readVerifiedDteQueryData } from '../../infrastructure/xml/signed-dte-query-data.js';
import { AuthenticateSiiUseCase } from './authenticate-sii.use-case.js';
import { StampInvoiceUseCase } from './stamp-invoice.use-case.js';
import { BuildDteXmlUseCase } from './build-dte-xml.use-case.js';
import { SignDteUseCase } from './sign-dte.use-case.js';
import { CreateEnvioDteUseCase } from './create-envio-dte.use-case.js';
import { SubmitEnvioDteUseCase } from './submit-envio-dte.use-case.js';
import { QueryEnvioStatusUseCase } from './query-envio-status.use-case.js';
import { QueryDteStatusUseCase } from './query-dte-status.use-case.js';
import { IssueInvoiceUseCase } from './issue-invoice.use-case.js';
import { CancelInvoiceUseCase, DEBIT_REASON, validateDebitDate } from './cancel-invoice.use-case.js';
import { formatSiiDate } from '../../infrastructure/xml/sii-timestamps.js';
import { verifySignedNote } from '../../infrastructure/xml/signed-dte-query-data.js';

const tenantId = 'tenant-test';
const environment = 'CERTIFICATION';
const rut = Rut.of('76123456-0');
const ephem = createEphemeralCertificate();
const certificate = DigitalCertificate.create({
  rutTitular: rut, certificatePem: ephem.certificatePem, privateKeyPem: ephem.privateKeyPem,
  validFrom: new Date(Date.now() - 3600000), validTo: new Date(Date.now() + 86400000)
});
const keys = new Map([33, 34, 56, 61].map(tipo => [
  tipo, crypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
] as const));

function syntheticCaf(tipoDte: TipoDte) {
  const key = keys.get(tipoDte.code)!;
  const jwk = key.publicKey.export({ format: 'jwk' });
  const m = Buffer.from(jwk.n!, 'base64url').toString('base64');
  const e = Buffer.from(jwk.e!, 'base64url').toString('base64');
  return Caf.create({
    tenantId, tipoDte, rutEmisor: rut, rangoDesde: 1, rangoHasta: 100,
    fechaAutorizacion: new Date('2026-01-01'), activo: true,
    clavePrivadaPem: key.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
    cafXml: `<CAF version="1.0"><DA><RE>76123456-0</RE><RS>PRUEBA</RS><TD>${tipoDte.code}</TD>` +
      '<RNG><D>1</D><H>100</H></RNG><FA>2026-01-01</FA>' +
      `<RSAPK><M>${m}</M><E>${e}</E></RSAPK><IDK>100</IDK></DA>` +
      '<FRMA algoritmo="SHA1withRSA">AQAB</FRMA></CAF>'
  });
}

async function setup(tipoDte: 33 | 34, mixed = false) {
  vi.stubEnv('SII_ENVIRONMENT', environment);
  const docs = new Map<string, Invoice>();
  const invoices: TransmissionRepository = {
    transition: vi.fn(),
    findByFolio: async (tenant, type, folio) => [...docs.values()].find(doc =>
      doc.tenantId === tenant && doc.tipoDte.code === type.code && doc.folio === folio) ?? null,
    findByIdempotencyKey: async (_, key) => docs.get(key) ?? null,
    save: async doc => { docs.set(doc.idempotencyKey!, doc); },
    findMany: vi.fn()
  };
  const records = new Map<string, CancellationRecord>();
  const identity = (r: Pick<CancellationRecord, 'tenantId' | 'environment' | 'tipoDte' | 'folio'>) =>
    JSON.stringify([r.tenantId, r.environment, r.tipoDte, r.folio]);
  const cancellations: CancellationRepository = {
    find: async source => records.get(identity(source)) ?? null,
    tryStart: async request => {
      if (records.has(identity(request)) || [...records.values()].some(r => r.idempotencyKey === request.idempotencyKey)) return false;
      records.set(identity(request), { ...request });
      return true;
    },
    release: async request => { records.delete(identity(request)); },
    flagForReview: async (request, folioNota) => { Object.assign(records.get(identity(request))!, { reviewRequired: true, folioNota }); }
  };
  const allocate = vi.fn(async (_tenant: string, type: TipoDte) => ({
    folio: type.code === 61 ? 9 : type.code === 56 ? 11 : 7, caf: syntheticCaf(type)
  }));
  const certs = { findActiveCertificate: async () => certificate, saveEncryptedCertificate: vi.fn() };
  const auth = { execute: vi.fn().mockResolvedValue({ token: 'test' }) } as unknown as AuthenticateSiiUseCase;
  const send = vi.fn().mockResolvedValue({ trackId: '0000012345' });
  const query = vi.fn().mockResolvedValue({ status: 'EPR' });
  const gateway: SiiGateway = { getSeed: vi.fn(), getToken: vi.fn(), sendDte: send, querySendStatus: query };
  const issue = new IssueInvoiceUseCase(
    { allocateNextFolio: allocate, saveCaf: vi.fn(), findActiveCaf: vi.fn(), getFolioStatus: vi.fn() },
    certs, invoices, new StampInvoiceUseCase(), new BuildDteXmlUseCase(), new SignDteUseCase(certs),
    new CreateEnvioDteUseCase(certs), new SubmitEnvioDteUseCase(auth, gateway)
  );
  const sync = new QueryEnvioStatusUseCase(auth, gateway, invoices);
  const original = (await issue.execute({
    tenantId, tipoDte, environment, idempotencyKey: 'original', validateXsd: true,
    fechaEmision: new Date('2026-09-04T01:30:00Z'),
    emisor: Issuer.create({
      rut, razonSocial: 'Empresa SpA', giro: 'Servicios', actividadEconomica: 620100,
      direccion: 'Avenida Central 123', comuna: 'Santiago', fchResol: '2026-01-01', nroResol: 80
    }),
    receptor: Receiver.create({
      rut: Rut.of('55666777-2'), razonSocial: 'Receptor SpA', giro: 'Comercio',
      direccion: 'Calle Norte 123', comuna: 'Providencia'
    }),
    items: [InvoiceItem.create({
      linea: 1, nombre: 'Consultoría', esExento: tipoDte === 34, cantidad: Money.fromInteger(2),
      precioUnitario: Money.fromInteger(5000), descuentoPct: 10
    }), ...(mixed ? [InvoiceItem.create({
      linea: 2, nombre: 'Exento', esExento: true, cantidad: Money.fromInteger(1),
      precioUnitario: Money.fromInteger(500)
    })] : [])]
  })).invoice;
  original.markAccepted();
  allocate.mockClear();
  send.mockClear();
  const uc = new CancelInvoiceUseCase(invoices, cancellations, issue);
  const request = { tenantId, tipoDte, folio: 7, environment, idempotencyKey: 'nc-1',
    razonRef: 'Anulación total & devolución' } as const;
  const refresh = () => sync.execute({
    tenantId, environment, trackId: '0000012345', rutCompany: rut, invoices: [docs.get('nc-1')!]
  });
  return { original, uc, request, refresh, allocate, send, query, docs, issue, invoices, cancellations, certs, auth, gateway, sync };
}

afterEach(() => vi.unstubAllEnvs());

async function acceptedCredit(tipo: 33 | 34 = 33, mixed = false) {
  const ctx = await setup(tipo, mixed);
  await ctx.uc.execute(ctx.request);
  await ctx.refresh();
  const credit = ctx.docs.get('nc-1')!;
  const debitRequest = { ...ctx.request, tipoDte: 61, folio: 9, razonRef: DEBIT_REASON, idempotencyKey: 'nd-1' };
  ctx.allocate.mockClear();
  ctx.send.mockClear().mockResolvedValue({ trackId: '0000056001', status: '0', rawResponse: '<STATUS>0</STATUS>' });
  vi.mocked(ctx.invoices.transition).mockClear();
  const syncDebit = () => ctx.sync.execute({
    tenantId, environment, trackId: '0000056001', rutCompany: rut, invoices: [ctx.docs.get('nd-1')!]
  });
  return { ...ctx, credit, debitRequest, syncDebit };
}

describe('DTE 56 de anulación total en certificación', () => {
  it.each([
    { tipo: 33, mixed: false, total: 10710 },
    { tipo: 34, mixed: false, total: 9000 },
    { tipo: 33, mixed: true, total: 11210 }
  ] as const)('anula el 61 de $tipo (mixta=$mixed) sin cambiar el historial', async ({ tipo, mixed, total }) => {
    const { original, credit, uc, request, debitRequest, syncDebit, docs, allocate, send, invoices } =
      await acceptedCredit(tipo, mixed);
    const before = structuredClone([original, credit]);
    const pending = await uc.execute(debitRequest);
    expect(pending).toMatchObject({
      factura: { tipoDte: tipo, folio: 7 }, estadoAnulacion: 'PENDING', estadoComercialFactura: 'CANCELLED',
      notaCredito: { tipoDte: 61, folio: 9, estado: 'ACCEPTED' },
      notaDebito: { tipoDte: 56, folio: 11, estado: 'SUBMITTED', trackId: '0000056001' }
    });
    expect(allocate).toHaveBeenCalledWith(tenantId, TipoDte.of(56), environment, rut.toCanonical());
    const debit = docs.get('nd-1')!;
    const xml = debit.signedDteXml!;
    const envelope = debit.envioDteXml!;
    expect(xml.match(/<Referencia>/g)).toHaveLength(1);
    for (const tag of ['<TipoDTE>56</TipoDTE>', '<TD>56</TD>', '<TpoDocRef>61</TpoDocRef>',
      '<FolioRef>9</FolioRef>', '<CodRef>1</CodRef>', `<FchRef>${formatSiiDate(credit.fechaEmision)}</FchRef>`,
      `<RazonRef>${DEBIT_REASON}</RazonRef>`, '<QtyItem>2</QtyItem>', '<PrcItem>5000</PrcItem>',
      '<DescuentoPct>10</DescuentoPct>', '<DescuentoMonto>1000</DescuentoMonto>',
      `<MntTotal>${total}</MntTotal>`]) expect(xml).toContain(tag);
    expect(xml).not.toMatch(/<TpoDocRef>3[34]</);
    if (tipo === 34) {
      expect(xml).toContain('<MntExe>9000</MntExe>');
      expect(xml).not.toMatch(/<(MntNeto|TasaIVA|IVA)>/);
    } else {
      expect(xml).toContain('<MntNeto>9000</MntNeto>');
      expect(xml).toContain('<IVA>1710</IVA>');
      if (mixed) expect(xml).toContain('<MntExe>500</MntExe>');
    }
    expect(debit.totales).toEqual(credit.totales);
    expect((await verifySignedNote(xml, 11, 56)).montoDte).toBe(String(total));
    expect(TedSigner.verify(xml, keys.get(56)!.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(true);
    expect(envelope).toContain('<TpoDTE>56</TpoDTE>');
    expect(envelope).toContain(xml.slice(xml.indexOf('<DTE ')).trimEnd());
    expect(Buffer.from(envelope, 'latin1').toString('latin1')).toBe(envelope);
    expect((await XsdValidator.validateEnvioDte(envelope)).isValid).toBe(true);
    EnvioDteBuilder.validateSignatures(envelope, ['F11T56']);
    expect(send.mock.calls[0][0].envioDteXml).toBe(envelope);
    expect(vi.mocked(invoices.transition).mock.calls.map(c => c[2].stage))
      .toEqual(['PREPARING', 'READY', 'SENDING', 'SUBMITTED']);
    await syncDebit();
    expect(await uc.status(debitRequest)).toMatchObject({ estadoAnulacion: 'CANCELLED', estadoComercialFactura: 'ACTIVE' });
    expect(await uc.status(request)).toMatchObject({
      estadoAnulacion: 'REVERSED', estadoComercialFactura: 'ACTIVE', notaDebito: { estado: 'ACCEPTED' }
    });
    expect(structuredClone([original, credit])).toEqual(before);
  });

  it('toma la descripción del XML firmado y no de copias editables', async () => {
    const { credit, uc, debitRequest, docs } = await acceptedCredit();
    Object.assign(credit.items[0], { nombre: 'otro' });
    await uc.execute(debitRequest);
    expect(docs.get('nd-1')!.items[0].nombre).toBe('Consultoría');
  });

  it('reserva una sola vez ante concurrencia y bloquea otra clave y otra razón', async () => {
    const { uc, debitRequest, allocate, send } = await acceptedCredit();
    const results = await Promise.all([uc.execute(debitRequest), uc.execute(debitRequest)]);
    expect(results.filter(r => r.isDuplicate)).toHaveLength(1);
    await expect(uc.execute({ ...debitRequest, idempotencyKey: 'distinta' })).rejects.toThrow('clave');
    await expect(uc.execute({ ...debitRequest, razonRef: 'otra' })).rejects.toThrow('razón fija');
    expect((await uc.execute(debitRequest)).isDuplicate).toBe(true);
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rechaza notas pendientes, inciertas y rechazadas, otro tenant y un XML alterado antes del CAF', async () => {
    const { credit, uc, debitRequest, allocate, send } = await acceptedCredit();
    for (const estado of [InvoiceStatus.SUBMITTED, InvoiceStatus.PERSISTED, InvoiceStatus.UNKNOWN, InvoiceStatus.REJECTED]) {
      vi.spyOn(credit, 'estado', 'get').mockReturnValueOnce(estado);
      await expect(uc.execute(debitRequest)).rejects.toThrow('aceptada');
    }
    await expect(uc.execute({ ...debitRequest, tenantId: 'otro' })).rejects.toThrow();
    await expect(uc.execute({ ...debitRequest, environment: 'PRODUCTION' })).rejects.toThrow();
    const altered = credit.signedDteXml!.replace('Consultoría', 'Cambio');
    vi.spyOn(credit, 'signedDteXml', 'get').mockReturnValue(altered);
    await expect(uc.execute(debitRequest)).rejects.toThrow('Firma');
    expect(allocate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('impide usar el CAF 61 en lugar del 56', async () => {
    const { uc, debitRequest, allocate, send } = await acceptedCredit();
    allocate.mockResolvedValueOnce({ folio: 11, caf: syntheticCaf(TipoDte.of(61)) });
    await expect(uc.execute(debitRequest)).rejects.toThrow('tipo DTE 61');
    expect(send).not.toHaveBeenCalled();
  });

  it('un rechazo del débito conserva el efecto del crédito y el estado fiscal de los tres DTE', async () => {
    const { uc, debitRequest, request, query, syncDebit, credit, original } = await acceptedCredit(34);
    await uc.execute(debitRequest);
    query.mockResolvedValue({ status: 'RECH' });
    await syncDebit();
    query.mockResolvedValue({ status: 'EPR' });
    await syncDebit();
    expect(await uc.status(debitRequest)).toMatchObject({ estadoAnulacion: 'REJECTED', estadoComercialFactura: 'CANCELLED' });
    expect((await uc.status(request)).estadoAnulacion).toBe('CANCELLED');
    expect([credit.estado, original.estado]).toEqual(['ACCEPTED', 'ACCEPTED']);
  });

  it.each(['READY', 'timeout'])('no reenvía después de interrupción en %s', async failure => {
    const { uc, debitRequest, invoices, allocate, send } = await acceptedCredit();
    if (failure === 'READY') {
      vi.mocked(invoices.transition).mockImplementation(async (_, __, step) => {
        if (step.stage === 'READY') throw new Error('corte');
      });
    } else send.mockRejectedValueOnce(new SiiConnectionError('timeout'));
    await expect(uc.execute(debitRequest)).rejects.toThrow();
    expect(await uc.execute(debitRequest)).toMatchObject({
      isDuplicate: true, requiereRevision: true, estadoComercialFactura: 'CANCELLED',
      notaDebito: { estado: failure === 'READY' ? 'PERSISTED' : 'UNKNOWN' }
    });
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(failure === 'READY' ? 0 : 1);
  });

  it('aplica el período tributario en Santiago incluso al cambiar de año', () => {
    expect(() => validateDebitDate('2026-12-17', new Date('2027-02-01T02:59:59Z'))).not.toThrow();
    expect(() => validateDebitDate('2026-12-17', new Date('2027-02-01T03:00:00Z'))).toThrow('período');
    expect(() => validateDebitDate('2026-12-17', new Date('2026-12-16T15:00:00Z'))).toThrow('período');
  });
});

async function interruptedExemptNote() {
  const ctx = await setup(34);
  const { invoices, uc, request, docs, cancellations, certs, auth, gateway, allocate, send } = ctx;
  // Interrupción entre la inserción inicial y la primera escritura del intento.
  vi.mocked(invoices.transition).mockRejectedValueOnce(new Error('interrupción'));
  await expect(uc.execute(request)).rejects.toThrow('interrupción');
  const saved = docs.get('nc-1')!;
  const record = await cancellations.find(request);
  Object.assign(record!, { reviewRequired: false });
  const updatedAt = new Date();
  const hydrate = () => Invoice.reconstitute({
    tenantId, environment, updatedAt, tipoDte: saved.tipoDte, folio: saved.folio,
    referencia: saved.referencia, idempotencyKey: saved.idempotencyKey,
    fechaEmision: saved.fechaEmision, emisor: saved.emisor, receptor: saved.receptor,
    items: [...saved.items], totales: saved.totales, estado: InvoiceStatus.PERSISTED,
    tedXml: saved.tedXml, dteXml: saved.dteXml, signedDteXml: saved.signedDteXml
  });
  const find = invoices.findByFolio;
  invoices.findByFolio = async (...args) => args[1].code === 61 ? hydrate() : find(...args);
  allocate.mockClear();
  const rawResponse = '<SII:RESPUESTA xmlns:SII="http://www.sii.cl/XMLSchema">' +
    '<SII:RESP_HDR><SII:ESTADO>0</SII:ESTADO></SII:RESP_HDR>' +
    '<SII:RESP_BODY><RECIBIDO>NO</RECIBIDO><ESTADO>FAU</ESTADO></SII:RESP_BODY></SII:RESPUESTA>';
  const diagnostic = { execute: vi.fn().mockResolvedValue({
    ESTADO: 'FAU', RECIBIDO: 'NO', TRACKID: null, RESP_HDR: 'ok', RESP_BODY: 'ok', rawResponse
  }) };
  const input = { tenantId, folio: 9, originalFolio: 7, originalTrackId: '0000012345',
    idempotencyKey: 'nc-1', updatedAt, historyChecked: true, expectedTotal: 9000,
    sha256: crypto.createHash('sha256').update(saved.signedDteXml!, 'latin1').digest('hex') } as const;
  const stages: string[] = [];
  let owner: string | undefined;
  let envelope: string | undefined;
  invoices.transition = vi.fn(async (inv, id, step) => {
    if (owner && owner !== id) throw new Error('bloqueada');
    owner = id;
    if (step.stage === 'READY') envelope = inv.envioDteXml;
    stages.push(step.stage);
  });
  send.mockImplementation(async ({ envioDteXml }) => {
    expect(stages).toEqual(['PREPARING', 'READY', 'SENDING']);
    expect(envioDteXml).toBe(envelope);
    return { trackId: '0000099999', rawResponse: '<STATUS>0</STATUS>' };
  });
  const recover = new RecoverExemptCancellationUseCase(invoices, cancellations, diagnostic,
    new TransmitPersistedInvoice(invoices, certs, new CreateEnvioDteUseCase(certs),
      new SubmitEnvioDteUseCase(auth, gateway)));
  return { ...ctx, recover, input, diagnostic, saved, stages, rawResponse };
}

describe('Recuperación controlada de la nota exenta', () => {
  it('dos operadores solo pueden transmitir una vez y conservan los bytes y el folio', async () => {
    const { recover, input, stages, send, allocate, invoices } = await interruptedExemptNote();
    const results = await Promise.allSettled([recover.execute(input), recover.execute(input)]);
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    expect(stages).toEqual(['PREPARING', 'READY', 'SENDING', 'SUBMITTED']);
    expect(send).toHaveBeenCalledTimes(1);
    expect(allocate).not.toHaveBeenCalled();
    expect(invoices.transition).toHaveBeenLastCalledWith(expect.anything(), expect.any(String),
      { stage: 'SUBMITTED', trackId: '0000099999', rawResponse: '<STATUS>0</STATUS>' });
    const result = results.find(x => x.status === 'fulfilled')!.value;
    expect(crypto.createHash('sha256').update(result.invoice.signedDteXml!, 'latin1').digest('hex')).toBe(input.sha256);
  });

  it('bloquea inconsistencias locales y respuestas ambiguas o con Track ID', async () => {
    const { recover, input, send, stages, diagnostic, rawResponse } = await interruptedExemptNote();
    for (const change of [{ sha256: 'otro' }, { updatedAt: new Date(0) }, { expectedTotal: 1 },
      { idempotencyKey: 'otra' }, { originalTrackId: 'otro' }]) {
      await expect(recover.execute({ ...input, ...change })).rejects.toThrow();
    }
    expect(diagnostic.execute).not.toHaveBeenCalled();
    for (const change of [{ ESTADO: 'DOK' }, { RECIBIDO: 'SI' }, { TRACKID: '123' },
      { rawResponse: rawResponse.replace('>0<', '>2<') },
      { rawResponse: rawResponse.replace('<RECIBIDO>', '<TRACKID>9</TRACKID><RECIBIDO>') }]) {
      diagnostic.execute.mockResolvedValueOnce({ ESTADO: 'FAU', RECIBIDO: 'NO', TRACKID: null,
        RESP_HDR: 'ok', RESP_BODY: 'ok', rawResponse, ...change });
      await expect(recover.execute(input)).rejects.toThrow('Consulta previa');
    }
    expect(stages).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('interrupción antes de la transmisión deja el sobre guardado sin POST', async () => {
    const { recover, input, auth, stages, send, uc, request } = await interruptedExemptNote();
    vi.mocked(auth.execute).mockRejectedValueOnce(new Error('sin sesión'));
    await expect(recover.execute(input)).rejects.toThrow('sin sesión');
    expect(stages).toEqual(['PREPARING', 'READY']);
    expect((await uc.execute(request)).isDuplicate).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('un timeout exige conciliación y bloquea la recuperación y el POST duplicado', async () => {
    const { recover, input, stages, send, uc, request } = await interruptedExemptNote();
    send.mockRejectedValueOnce(new SiiConnectionError('timeout'));
    await expect(recover.execute(input)).rejects.toThrow('timeout');
    expect(stages).toEqual(['PREPARING', 'READY', 'SENDING', 'UNCERTAIN']);
    await expect(recover.execute(input)).rejects.toThrow('bloqueada');
    expect((await uc.execute(request)).isDuplicate).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('Anulación total por DTE 61 con repositorios y SII en memoria', () => {
  it.each([
    { tipo: 33, mixed: false, total: 10710 },
    { tipo: 33, mixed: true, total: 11210 },
    { tipo: 34, mixed: false, total: 9000 }
  ] as const)('firma y valida la anulación de $tipo (mixta=$mixed)', async ({ tipo, mixed, total }) => {
    const { original, uc, request, refresh, allocate, docs } = await setup(tipo, mixed);
    const before = structuredClone(original);
    const result = await uc.execute(request);
    expect(result.estadoAnulacion).toBe('PENDING');
    expect(allocate).toHaveBeenCalledWith(tenantId, TipoDte.of(61), environment, rut.toCanonical());
    const note = docs.get('nc-1')!;
    const xml = note.signedDteXml!;
    const envelope = note.envioDteXml!;
    expect(note.totales).toEqual(original.totales);
    expect(xml).toContain('<TipoDTE>61</TipoDTE>');
    expect(xml).toContain('<TD>61</TD>');
    expect(xml).toContain(`<MNT>${total}</MNT>`);
    expect(xml).toContain(`<MntTotal>${total}</MntTotal>`);
    expect(xml).toContain(`<TpoDocRef>${tipo}</TpoDocRef>`);
    expect(xml).toContain('<FolioRef>7</FolioRef>');
    expect(xml).toContain('<FchRef>2026-09-03</FchRef>');
    expect(xml).toContain('<CodRef>1</CodRef>');
    expect(xml).toContain('<RazonRef>Anulación total &amp; devolución</RazonRef>');
    expect(xml.indexOf('<Referencia>')).toBeGreaterThan(xml.lastIndexOf('</Detalle>'));
    expect(xml.indexOf('</Referencia>')).toBeLessThan(xml.indexOf('<TED '));
    if (tipo === 34) {
      expect(xml).not.toMatch(/<(MntNeto|IVA|TasaIVA)>/);
      expect(xml).toContain('<MntExe>9000</MntExe>');
    } else {
      expect(xml).toContain('<IVA>1710</IVA>');
      if (mixed) expect(xml).toContain('<MntExe>500</MntExe>');
    }
    expect(envelope).toContain('<TpoDTE>61</TpoDTE>');
    expect((await XsdValidator.validateSignedDte(xml)).errors).toEqual([]);
    expect((await XsdValidator.validateEnvioDte(envelope)).errors).toEqual([]);
    expect(TedSigner.verify(xml, keys.get(61)!.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(true);
    expect(() => EnvioDteBuilder.validateSignatures(envelope, ['F9T61'])).not.toThrow();
    expect(readVerifiedDteQueryData(xml, envelope, 61, 9).montoDte).toBe(String(total));
    await refresh();
    expect((await uc.status(request)).estadoAnulacion).toBe('CANCELLED');
    expect(structuredClone(original)).toEqual(before);
  });

  it('diagnostica una nota exenta sin sobre con los datos y firma del DTE individual', async () => {
    const { uc, request, docs } = await setup(34);
    await uc.execute(request);
    const note = docs.get('nc-1')!;
    const signedDteXml = note.signedDteXml!;
    const expected = readVerifiedDteQueryData(signedDteXml, note.envioDteXml!, 61, 9);
    const execute = vi.fn().mockResolvedValue({ token: 'local' });
    const queryDteStatus = vi.fn().mockResolvedValue({ ESTADO: 'DOK', TRACKID: '00000123' });
    const diagnostic = new QueryDteStatusUseCase({ execute }, { queryDteStatus });
    const input = { tenantId, environment, tipoDte: 61, folio: 9, signedDteXml } as const;
    expect(await diagnostic.execute(input)).toMatchObject({ ESTADO: 'DOK', TRACKID: '00000123' });
    expect(execute).toHaveBeenCalledWith({ tenantId, environment });
    expect(queryDteStatus).toHaveBeenCalledWith({ ...expected, token: 'local', env: environment });
    expect(note.signedDteXml).toBe(signedDteXml);
    await diagnostic.execute({ ...input, envioDteXml: note.envioDteXml });
    expect(queryDteStatus).toHaveBeenCalledTimes(2);
  });

  it('bloquea XML alterado, sobre inconsistente y diagnóstico fuera de certificación antes de autenticar', async () => {
    const { uc, request, docs } = await setup(34);
    await uc.execute(request);
    const note = docs.get('nc-1')!;
    const signedDteXml = note.signedDteXml!;
    const input = { tenantId, environment, tipoDte: 61, folio: 9, signedDteXml } as const;
    const execute = vi.fn();
    const queryDteStatus = vi.fn();
    const diagnostic = new QueryDteStatusUseCase({ execute }, { queryDteStatus });
    for (const change of [
      { signedDteXml: undefined }, { signedDteXml: '<DTE/>' }, { folio: 10 }, { tipoDte: 34 },
      { environment: 'PRODUCTION' as const }, { environment: undefined },
      { signedDteXml: signedDteXml.replace('<MntTotal>9000', '<MntTotal>9001') },
      { envioDteXml: '' },
      { envioDteXml: note.envioDteXml!.replace('<MntTotal>9000', '<MntTotal>9001') }
    ]) await expect(diagnostic.execute({ ...input, ...change })).rejects.toThrow();
    const verify = vi.spyOn(TedSigner, 'verify').mockReturnValueOnce(false);
    try {
      await expect(diagnostic.execute(input)).rejects.toThrow('FRMT');
    } finally {
      verify.mockRestore();
    }
    vi.stubEnv('SII_ENVIRONMENT', 'PRODUCTION');
    await expect(diagnostic.execute(input)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(queryDteStatus).not.toHaveBeenCalled();
  });

  it('serializa solicitudes simultáneas y bloquea otra clave o razón', async () => {
    const { uc, request, allocate, send } = await setup(33);
    const results = await Promise.all([uc.execute(request), uc.execute(request)]);
    expect(results.map(r => r.isDuplicate).sort()).toEqual([false, true]);
    expect((await uc.execute(request)).notaCredito.folio).toBe(9);
    await expect(uc.execute({ ...request, idempotencyKey: 'otra' })).rejects.toThrow('clave');
    await expect(uc.execute({ ...request, razonRef: 'Cambio' })).rejects.toThrow('clave');
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('identifica una factura histórica por el CAF firmado sin modificarla ni migrarla', async () => {
    const { uc, request, original, docs } = await setup(34);
    const historical = Invoice.reconstitute({
      tenantId, tipoDte: original.tipoDte, folio: original.folio,
      fechaEmision: original.fechaEmision, emisor: original.emisor, receptor: original.receptor,
      items: [...original.items], totales: original.totales, estado: InvoiceStatus.ACCEPTED,
      signedDteXml: original.signedDteXml, envioDteXml: original.envioDteXml
    });
    docs.set('original', historical);
    expect((await uc.execute(request)).estadoAnulacion).toBe('PENDING');
    expect(historical.environment).toBeUndefined();
    expect(historical.estado).toBe(InvoiceStatus.ACCEPTED);
  });

  it('detecta diferencias con la fecha del XML enviado antes de reservar folio', async () => {
    const { uc, request, original, allocate } = await setup(33);
    original.fechaEmision.setUTCDate(7);
    await expect(uc.execute(request)).rejects.toThrow('no coinciden');
    expect(allocate).not.toHaveBeenCalled();
  });

  it('un rechazo no anula la factura ni se reenvía al repetir la solicitud', async () => {
    const { uc, request, original, query, refresh, send } = await setup(34);
    await uc.execute(request);
    query.mockResolvedValue({ status: 'RECH' });
    await refresh();
    expect((await uc.execute(request)).estadoAnulacion).toBe('REJECTED');
    expect(original.estado).toBe(InvoiceStatus.ACCEPTED);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('no vuelve a emitir tras un timeout de entrega', async () => {
    const { uc, request, allocate, send } = await setup(33);
    send.mockRejectedValueOnce(new SiiConnectionError('timeout'));
    await expect(uc.execute(request)).rejects.toThrow('timeout');
    expect(await uc.execute(request)).toMatchObject({
      estadoAnulacion: 'PENDING', requiereRevision: true, notaCredito: { estado: 'UNKNOWN', folio: 9 }
    });
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('no cambia una anulación aceptada por una respuesta posterior indeterminada', async () => {
    const { uc, request, query, refresh } = await setup(33);
    await uc.execute(request);
    await refresh();
    query.mockResolvedValue({ status: 'UNKNOWN' });
    await refresh();
    expect((await uc.status(request)).estadoAnulacion).toBe('CANCELLED');
  });

  it('bloquea un CAF de factura aunque se intente asociar al folio de la nota', async () => {
    const { uc, request, allocate, send } = await setup(34);
    allocate.mockResolvedValueOnce({ folio: 9, caf: syntheticCaf(TipoDte.of(34)) });
    await expect(uc.execute(request)).rejects.toThrow('tipo DTE 34');
    expect(send).not.toHaveBeenCalled();
    expect((await uc.status(request)).requiereRevision).toBe(true);
  });

  it('permite reintentar al cargar el CAF 61 si no se llegó a asignar folio', async () => {
    const { uc, request, allocate, send } = await setup(34);
    allocate.mockRejectedValueOnce(new NoActiveCafError(tenantId, 61));
    await expect(uc.execute(request)).rejects.toThrow(NoActiveCafError);
    expect(send).not.toHaveBeenCalled();
    expect((await uc.execute(request)).notaCredito.tipoDte).toBe(61);
  });

  it('rechaza emisor, ambiente, tipos, razones y estados inválidos antes de asignar', async () => {
    const { uc, request, allocate, original } = await setup(33);
    for (const changes of [
      { tenantId: 'otro' }, { tipoDte: 34 }, { tipoDte: 61 }, { folio: 99 },
      { environment: 'PRODUCTION' as const }, { razonRef: ' ' }, { razonRef: 'a'.repeat(91) },
      { razonRef: '❌' }, { idempotencyKey: 'original' }
    ]) await expect(uc.execute({ ...request, ...changes })).rejects.toThrow();
    original.markUnknown();
    await expect(uc.execute(request)).rejects.toThrow('aceptada');
    expect(allocate).not.toHaveBeenCalled();
  });
});
