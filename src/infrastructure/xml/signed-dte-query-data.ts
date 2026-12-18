import { create } from 'xmlbuilder2';
import type { XMLBuilder } from 'xmlbuilder2/lib/interfaces.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import type { SiiDteStatusData } from '../../domain/sii/values/sii-domain.types.js';
import type { Invoice } from '../../domain/dte/entities/invoice.entity.js';
import { formatSiiDate } from './sii-timestamps.js';
import { DteSigner } from '../crypto/dte-signer.js';
import { TedSigner } from '../crypto/ted-signer.js';
import { findXmlFragments } from './xml-fragments.js';
import { XsdValidator } from './xsd-validator.js';
import { findNonLatin1CodePoint } from './xml-encoding.js';

const dsig = 'http://www.w3.org/2000/09/xmldsig#';

export function isNamed({ node }: XMLBuilder, name: string, namespace?: string): boolean {
  return 'localName' in node && node.localName === name &&
    (namespace === undefined || ('namespaceURI' in node && node.namespaceURI === namespace));
}

export function child(parent: XMLBuilder | undefined, name: string, namespace?: string) {
  return parent?.find((candidate) => isNamed(candidate, name, namespace));
}

export function field(parent: XMLBuilder | undefined, name: string, namespace?: string): string {
  const value = child(parent, name, namespace)?.node.textContent?.trim();
  if (!value) {
    throw new FiscalValidationError(`Falta ${name} en el XML firmado del DTE`);
  }
  return value;
}

function headerOf(dte: XMLBuilder) {
  return child(child(dte, 'Documento'), 'Encabezado');
}

function readData(dte: XMLBuilder): SiiDteStatusData {
  const header = headerOf(dte);
  const id = child(header, 'IdDoc');
  const emisor = field(child(header, 'Emisor'), 'RUTEmisor');
  const receptor = field(child(header, 'Receptor'), 'RUTRecep');
  const date = field(id, 'FchEmis');
  const firmaDte = field(child(dte, 'Signature', dsig), 'SignatureValue', dsig)
    .replace(/\s/g, '');
  const rutPattern = /^\d+-[\dK]$/;
  if (!rutPattern.test(emisor) || !rutPattern.test(receptor) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new FiscalValidationError('RUT o fecha inválidos en el XML firmado del DTE');
  }
  const [rutEmpresa, dvEmpresa] = emisor.split('-');
  const [rutReceptor, dvReceptor] = receptor.split('-');
  const [year, month, day] = date.split('-');

  return {
    rutEmpresa,
    dvEmpresa,
    rutReceptor,
    dvReceptor,
    tipoDte: field(id, 'TipoDTE'),
    folioDte: field(id, 'Folio'),
    fechaEmisionDte: `${day}-${month}-${year}`,
    montoDte: field(child(header, 'Totales'), 'MntTotal'),
    firmaDte
  };
}

// Comparar los importes guardados con el documento que realmente se envió.
export function readCancellationDate(original: Invoice): string {
  if (!original.signedDteXml || !original.envioDteXml || !original.folio) {
    throw new FiscalValidationError('Faltan los XML de la factura original');
  }
  const data = readVerifiedDteQueryData(
    original.signedDteXml, original.envioDteXml, original.tipoDte.code, original.folio
  );
  const date = data.fechaEmisionDte.split('-').reverse().join('-');
  const root = create(original.signedDteXml).root();
  const totals = child(headerOf(root), 'Totales');
  const amount = (name: string) => Number(child(totals, name)?.node.textContent ?? 0);
  const lines = child(root, 'Documento')?.filter((node) => isNamed(node, 'Detalle')) ?? [];
  if (date !== formatSiiDate(original.fechaEmision) ||
      original.emisor.rut.toCanonical() !== `${data.rutEmpresa}-${data.dvEmpresa}` ||
      original.receptor.rut.toCanonical() !== `${data.rutReceptor}-${data.dvReceptor}` ||
      Number(data.montoDte) !== original.totales.getTotalClp() ||
      amount('MntNeto') !== original.totales.getNetoClp() ||
      amount('MntExe') !== original.totales.getExentoClp() ||
      amount('IVA') !== original.totales.getIvaClp() ||
      amount('TasaIVA') !== original.totales.tasaIva ||
      lines.length !== original.items.length ||
      lines.some((line, index) => {
        const item = original.items[index];
        return Number(field(line, 'NroLinDet')) !== item.linea ||
          Number(field(line, 'MontoItem')) !== item.getMontoItemClp() ||
          (original.tipoDte.isFacturaExenta() || child(line, 'IndExe')?.node.textContent === '1') !== item.esExento;
      })) {
    throw new FiscalValidationError('Los datos fiscales guardados no coinciden con el XML original');
  }
  return date;
}

export function readStandaloneCreditNoteData(xml: string, folio: number) {
  return verifySignedNote(xml, folio, 61);
}

// Certificación. La vista XSD no sustituye los bytes firmados.
export async function verifySignedNote(
  xml: string,
  folio: number,
  tipo: 56 | 61
): Promise<SiiDteStatusData> {
  if (findNonLatin1CodePoint(xml) !== undefined || /<!DOCTYPE/i.test(xml) ||
      !(await XsdValidator.validateSignedDte(xml)).isValid) {
    throw new FiscalValidationError('El DTE individual no cumple el XSD o la codificación requerida');
  }
  if (!DteSigner.verify(xml, `F${folio}T${tipo}`)) {
    throw new FiscalValidationError('Firma o digest del DTE individual inválido');
  }
  const root = create(xml).root();
  const data = readData(root);
  if (data.tipoDte !== String(tipo) || data.folioDte !== String(folio)) {
    throw new FiscalValidationError('El DTE firmado no corresponde a la nota solicitada');
  }
  const [ted, extra] = findXmlFragments(xml, 'DTE/Documento/TED');
  const dd = child(child(child(root, 'Documento'), 'TED'), 'DD');
  const da = child(child(dd, 'CAF'), 'DA');
  const range = child(da, 'RNG');
  const issuer = `${data.rutEmpresa}-${data.dvEmpresa}`;
  if (!ted || extra || field(da, 'IDK') !== '100' || field(da, 'TD') !== String(tipo) ||
      field(da, 'RE') !== issuer || folio < Number(field(range, 'D')) ||
      folio > Number(field(range, 'H')) || field(dd, 'RE') !== issuer ||
      field(dd, 'RR') !== `${data.rutReceptor}-${data.dvReceptor}` ||
      field(dd, 'TD') !== data.tipoDte || field(dd, 'F') !== data.folioDte ||
      field(dd, 'MNT') !== data.montoDte ||
      field(dd, 'FE') !== data.fechaEmisionDte.split('-').reverse().join('-')) {
    throw new FiscalValidationError('El TED o el CAF de certificación no coincide con la nota');
  }
  const rsa = child(da, 'RSAPK');
  let valid = false;
  try {
    const pem = TedSigner.convertModulusExponentToPem(field(rsa, 'M'), field(rsa, 'E'));
    valid = TedSigner.verify(xml.slice(ted.start, ted.end), pem);
  } catch {
    throw new FiscalValidationError('Clave pública del CAF inválida');
  }
  if (!valid) throw new FiscalValidationError('Firma FRMT del TED inválida');
  return data;
}

export async function verifyExemptCancellation(note: Invoice, original: Invoice) {
  const xml = note.signedDteXml!;
  const data = await readStandaloneCreditNoteData(xml, note.folio!);
  const sourceDate = readCancellationDate(original);
  const ref = note.referencia;
  const document = child(create(xml).root(), 'Documento');
  const references = document?.filter(node => isNamed(node, 'Referencia')) ?? [];
  const totals = child(child(document, 'Encabezado'), 'Totales');
  const lines = document?.filter(node => isNamed(node, 'Detalle')) ?? [];
  const total = original.totales.getTotalClp();
  if (!ref || ref.tpoDocRef !== 34 || original.tipoDte.code !== 34 ||
      ref.folioRef !== original.folio || ref.fchRef !== sourceDate || ref.codRef !== 1 ||
      references.length !== 1 || field(references[0], 'TpoDocRef') !== '34' ||
      field(references[0], 'FolioRef') !== String(original.folio) ||
      field(references[0], 'FchRef') !== sourceDate || field(references[0], 'CodRef') !== '1' ||
      field(references[0], 'RazonRef') !== ref.razonRef ||
      formatSiiDate(note.fechaEmision) !== data.fechaEmisionDte.split('-').reverse().join('-') ||
      !note.tedXml || !xml.includes(note.tedXml) ||
      [original, note].some(inv =>
        inv.emisor.rut.toCanonical() !== `${data.rutEmpresa}-${data.dvEmpresa}` ||
        inv.receptor.rut.toCanonical() !== `${data.rutReceptor}-${data.dvReceptor}` ||
        inv.totales.getExentoClp() !== total || inv.totales.getTotalClp() !== total ||
        inv.totales.getIvaClp() !== 0 || inv.totales.getNetoClp() !== 0 || inv.totales.tasaIva !== 0) ||
      field(totals, 'MntExe') !== String(total) || data.montoDte !== String(total) ||
      ['IVA', 'MntNeto', 'TasaIVA'].some(tag => child(totals, tag)) ||
      lines.length !== original.items.length || lines.length !== note.items.length ||
      lines.some((line, i) => field(line, 'IndExe') !== '1' ||
        [original.items[i], note.items[i]].some(item => !item.esExento ||
          field(line, 'NroLinDet') !== String(item.linea) ||
          field(line, 'MontoItem') !== String(item.getMontoItemClp())))) {
    throw new FiscalValidationError('La nota firmada no corresponde a la anulación total exenta');
  }
}

export function readVerifiedDteQueryData(
  signedDteXml: string,
  envioDteXml: string,
  tipoDte: number,
  folio: number
): SiiDteStatusData {
  let signedDte: XMLBuilder;
  let envelope: XMLBuilder;
  try {
    signedDte = create(signedDteXml).root();
    envelope = create(envioDteXml).root();
  } catch {
    throw new FiscalValidationError('No se pudo leer el XML firmado o el sobre EnvioDTE guardado');
  }
  if (!isNamed(signedDte, 'DTE') || !isNamed(envelope, 'EnvioDTE')) {
    throw new FiscalValidationError('Se requiere el DTE firmado y su sobre EnvioDTE guardado');
  }

  const data = readData(signedDte);
  if (data.tipoDte !== String(tipoDte) || data.folioDte !== String(folio)) {
    throw new FiscalValidationError('El tipo DTE o folio del XML firmado difieren de los solicitados');
  }
  const matches = child(envelope, 'SetDTE')?.filter((dte) => {
    if (!isNamed(dte, 'DTE')) return false;
    const id = child(headerOf(dte), 'IdDoc');
    return child(id, 'TipoDTE')?.node.textContent?.trim() === data.tipoDte &&
      child(id, 'Folio')?.node.textContent?.trim() === data.folioDte;
  });
  if (matches?.length !== 1) {
    throw new FiscalValidationError('El sobre guardado debe contener exactamente un DTE del tipo y folio solicitados');
  }

  const sentData = readData(matches[0]);
  for (const key of Object.keys(data) as (keyof SiiDteStatusData)[]) {
    if (sentData[key] !== data[key]) {
      throw new FiscalValidationError(`El campo ${key} difiere entre el DTE firmado y el sobre guardado`);
    }
  }
  return data;
}
