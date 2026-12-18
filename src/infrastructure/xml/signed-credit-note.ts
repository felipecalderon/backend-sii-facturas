import { create } from 'xmlbuilder2';
import type { XMLBuilder } from 'xmlbuilder2/lib/interfaces.js';
import { Invoice } from '../../domain/dte/entities/invoice.entity.js';
import { InvoiceItem } from '../../domain/dte/entities/invoice-item.entity.js';
import { Issuer } from '../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../domain/dte/entities/receiver.entity.js';
import { InvoiceTotals } from '../../domain/dte/values/invoice-totals.vo.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { Money } from '../../domain/shared/money.vo.js';
import { Rut } from '../../domain/shared/rut.vo.js';
import { child, field, isNamed, readCancellationDate, verifySignedNote } from './signed-dte-query-data.js';
import { EnvioDteBuilder } from './envio-dte-builder.js';
import { findXmlFragments } from './xml-fragments.js';
import { XsdValidator } from './xsd-validator.js';

function optional(parent: XMLBuilder | undefined, name: string) {
  return child(parent, name)?.node.textContent?.trim() || undefined;
}

function readItem(line: XMLBuilder) {
  const pct = optional(line, 'DescuentoPct');
  const discount = optional(line, 'DescuentoMonto');
  const exempt = optional(line, 'IndExe');
  if ((exempt && exempt !== '1') || child(line, 'RecargoMonto') || child(line, 'CodImpAdic')) {
    throw new FiscalValidationError('Detalle de nota de crédito fuera del alcance de anulación');
  }
  const item = InvoiceItem.create({
    linea: Number(field(line, 'NroLinDet')), nombre: field(line, 'NmbItem'),
    descripcion: optional(line, 'DscItem'), esExento: exempt === '1',
    cantidad: Money.fromDecimal(field(line, 'QtyItem')),
    precioUnitario: Money.fromDecimal(field(line, 'PrcItem')),
    descuentoPct: pct ? Number(pct) : undefined,
    descuentoMonto: discount ? Money.fromDecimal(discount) : undefined
  });
  if (item.getMontoItemClp() !== Number(field(line, 'MontoItem'))) {
    throw new FiscalValidationError('Cantidad, precio y descuento no reproducen el monto firmado');
  }
  return item;
}

// La resolución de carátula no está en Documento. Los datos de negocio se leen del 61 firmado.
export async function readCreditNoteForCancellation(stored: Invoice) {
  const { signedDteXml: xml, envioDteXml: envelope, folio, referencia: ref } = stored;
  if (!xml || !envelope || !folio || !stored.trackId || !ref || ref.codRef !== 1 ||
      ![33, 34].includes(ref.tpoDocRef) || (stored.transmissionStage && stored.transmissionStage !== 'SUBMITTED')) {
    throw new FiscalValidationError('Falta evidencia de emisión de la nota 61 o su referencia original');
  }
  await verifySignedNote(xml, folio, 61);
  if (/<!DOCTYPE/i.test(envelope) || !(await XsdValidator.validateEnvioDte(envelope)).isValid) {
    throw new FiscalValidationError('Sobre de la nota original inválido');
  }
  EnvioDteBuilder.validateSignatures(envelope, [`F${folio}T61`]);
  const [inner] = findXmlFragments(envelope, 'EnvioDTE/SetDTE/DTE');
  const [root] = findXmlFragments(xml, 'DTE');
  if (!inner || !root || envelope.slice(inner.start, inner.end) !== xml.slice(root.start, root.end)) {
    throw new FiscalValidationError('El DTE 61 difiere del enviado');
  }
  const fchRef = readCancellationDate(stored);
  const doc = child(create(xml).root(), 'Documento')!;
  const refs = doc.filter(n => isNamed(n, 'Referencia'));
  if (refs.length !== 1 || field(refs[0], 'TpoDocRef') !== String(ref.tpoDocRef) ||
      field(refs[0], 'FolioRef') !== String(ref.folioRef) || field(refs[0], 'FchRef') !== ref.fchRef ||
      field(refs[0], 'CodRef') !== '1' || field(refs[0], 'RazonRef') !== ref.razonRef) {
    throw new FiscalValidationError('Referencia histórica del 61 inconsistente');
  }
  const header = child(doc, 'Encabezado');
  const issuer = child(header, 'Emisor');
  const receiver = child(header, 'Receptor');
  const totals = child(header, 'Totales');
  const emisor = Issuer.create({
    rut: Rut.of(field(issuer, 'RUTEmisor')), razonSocial: field(issuer, 'RznSoc'),
    giro: field(issuer, 'GiroEmis'), actividadEconomica: Number(field(issuer, 'Acteco')),
    direccion: field(issuer, 'DirOrigen'), comuna: field(issuer, 'CmnaOrigen'),
    ciudad: optional(issuer, 'CiudadOrigen'), telefono: optional(issuer, 'Telefono'),
    correo: optional(issuer, 'CorreoEmisor'), fchResol: stored.emisor.fchResol, nroResol: stored.emisor.nroResol
  });
  const receptor = Receiver.create({
    rut: Rut.of(field(receiver, 'RUTRecep')), razonSocial: field(receiver, 'RznSocRecep'),
    giro: field(receiver, 'GiroRecep'), direccion: field(receiver, 'DirRecep'),
    comuna: field(receiver, 'CmnaRecep'), ciudad: optional(receiver, 'CiudadRecep'),
    contacto: optional(receiver, 'Contacto'), correo: optional(receiver, 'CorreoRecep')
  });
  const items = doc.filter(n => isNamed(n, 'Detalle')).map(readItem);
  const tasa = optional(totals, 'TasaIVA');
  const totales = InvoiceTotals.calculateFromItems(items, Number(tasa ?? 0));
  const exenta = items.every(item => item.esExento);
  if (child(doc, 'DscRcgGlobal') || child(totals, 'ImptoReten') ||
      exenta !== (ref.tpoDocRef === 34) ||
      (exenta ? !!(tasa || child(totals, 'IVA') || child(totals, 'MntNeto')) : !tasa || Number(tasa) <= 0) ||
      Number(optional(totals, 'MntNeto') ?? 0) !== totales.getNetoClp() ||
      Number(optional(totals, 'MntExe') ?? 0) !== totales.getExentoClp() ||
      Number(optional(totals, 'IVA') ?? 0) !== totales.getIvaClp() ||
      Number(field(totals, 'MntTotal')) !== totales.getTotalClp()) {
    throw new FiscalValidationError('Los totales del 61 no se pueden reproducir íntegramente');
  }
  const source = Invoice.reconstitute({
    tenantId: stored.tenantId, environment: stored.environment, tipoDte: stored.tipoDte,
    folio, fechaEmision: stored.fechaEmision, estado: stored.estado, referencia: ref,
    emisor, receptor, items, totales, trackId: stored.trackId
  });
  return { source, fchRef };
}
