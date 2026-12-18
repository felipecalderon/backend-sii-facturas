import { SignedXml } from 'xml-crypto';
import { DteSigner } from '../crypto/dte-signer.js';
import { findXmlFragments, readXmlAttribute } from './xml-fragments.js';
import { formatSiiTimestamp, readSiiTimestamp } from './sii-timestamps.js';
import { buildSiiKeyInfo, formatSiiSignature } from '../crypto/sii-signature-format.js';
import { DigitalCertificate } from '../../domain/certificate/values/digital-certificate.vo.js';
import { Rut } from '../../domain/shared/rut.vo.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import {
  findNonLatin1CodePoint,
  formatUnicodeCodePoint
} from './xml-encoding.js';

export interface EnvioDteOptions {
  rutEmisor: Rut;
  rutEnvia: Rut;
  rutReceptor?: Rut; // Por defecto '60803000-K' del SII
  fchResol: string; // Formato AAAA-MM-DD
  nroResol: number;
  tmstFirmaEnv?: Date;
  tipoDte?: number;
}

export class EnvioDteBuilder {
  public static buildAndSign(
    signedDteXmls: string[],
    certificate: DigitalCertificate,
    options: EnvioDteOptions
  ): string {
    if (!signedDteXmls || signedDteXmls.length === 0) {
      throw new FiscalValidationError(
        'No se puede crear un EnvioDTE sin al menos un DTE'
      );
    }

    const rutEmisorStr = options.rutEmisor.toCanonical();
    const rutEnviaStr = options.rutEnvia.toCanonical();
    const rutReceptorStr = (
      options.rutReceptor ?? Rut.of('60803000-K')
    ).toCanonical();
    const fchResol = options.fchResol;
    const nroResol = options.nroResol;
    if (!fchResol || !/^\d{4}-\d{2}-\d{2}$/.test(fchResol)) {
      throw new FiscalValidationError(
        'La carátula del EnvioDTE requiere fchResol (AAAA-MM-DD) con la fecha de la resolución de autorización del emisor'
      );
    }
    if (
      typeof nroResol !== 'number' ||
      !Number.isInteger(nroResol) ||
      nroResol < 0 ||
      nroResol > 999999
    ) {
      throw new FiscalValidationError(
        'La carátula del EnvioDTE requiere nroResol entero entre 0 y 999999 con el número de la resolución de autorización del emisor'
      );
    }
    const tipoDte = options.tipoDte ?? 33;
    const nroDte = signedDteXmls.length;

    // El prólogo queda fuera del fragmento. Las etiquetas y el contenido del
    // DTE se copian literalmente antes de firmar SetDTE.
    const dteFragments = signedDteXmls.map((xml) => {
      const fragment = xml.replace(/^\uFEFF?\s*(?:<\?xml\s[^?]*\?>\s*)?/, '').trimEnd();
      const [root, ...otherDtes] = findXmlFragments(fragment, 'DTE');
      if (root?.start !== 0 || root.end !== fragment.length || otherDtes.length) {
        throw new FiscalValidationError(
          'El XML firmado debe tener un nodo raíz DTE para integrarse en EnvioDTE'
        );
      }
      return fragment;
    });

    // 2. Construir árbol XML preliminar de EnvioDTE respetando saltos e indentación del estándar SII
    const unsignedEnvioXml =
      `<EnvioDTE xmlns="http://www.sii.cl/SiiDte" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.sii.cl/SiiDte EnvioDTE_v10.xsd" version="1.0">\n` +
      `<SetDTE ID="SetDoc">\n` +
      ` <Caratula version="1.0">\n` +
      `  <RutEmisor>${rutEmisorStr}</RutEmisor>\n` +
      `  <RutEnvia>${rutEnviaStr}</RutEnvia>\n` +
      `  <RutReceptor>${rutReceptorStr}</RutReceptor>\n` +
      `  <FchResol>${fchResol}</FchResol>\n` +
      `  <NroResol>${nroResol}</NroResol>\n` +
      `  <TmstFirmaEnv></TmstFirmaEnv>\n` +
      `  <SubTotDTE>\n` +
      `   <TpoDTE>${tipoDte}</TpoDTE>\n` +
      `   <NroDTE>${nroDte}</NroDTE>\n` +
      `  </SubTotDTE>\n` +
      ` </Caratula>\n` +
      dteFragments.join('\n') +
      `\n</SetDTE>\n` +
      `</EnvioDTE>`;

    const nonLatin1CodePoint = findNonLatin1CodePoint(unsignedEnvioXml);
    if (nonLatin1CodePoint !== undefined) {
      throw new FiscalValidationError(
        `El EnvioDTE contiene U+${formatUnicodeCodePoint(nonLatin1CodePoint)}, no representable en ISO-8859-1`
      );
    }

    // 3. Firmar el SetDTE ya ensamblado: no aplicar pretty-print ni normalizar
    // espacios después de este punto, porque son nodos de texto incluidos por C14N.
    const sig = new SignedXml();
    sig.idAttributes = ['ID', 'Id', 'id'];
    sig.privateKey = certificate.privateKeyPem;
    sig.publicCert = certificate.certificatePem;
    sig.signatureAlgorithm = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
    sig.canonicalizationAlgorithm =
      'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

    sig.addReference({
      xpath: `//*[@ID='SetDoc']`,
      transforms: ['http://www.w3.org/TR/2001/REC-xml-c14n-20010315'],
      digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1'
    });

    sig.getKeyInfoContent = () => buildSiiKeyInfo(certificate);

    const documentTimestamps = dteFragments.map((xml) => ({
      tsted: readSiiTimestamp(xml, 'TSTED'),
      tmstFirma: readSiiTimestamp(xml, 'TmstFirma')
    }));
    const tmstFirmaEnv = formatSiiTimestamp(options.tmstFirmaEnv ?? new Date());
    for (const { tsted, tmstFirma } of documentTimestamps) {
      if (tsted > tmstFirma || tmstFirma > tmstFirmaEnv) {
        throw new FiscalValidationError('El envío requiere TSTED <= TmstFirma <= TmstFirmaEnv');
      }
    }
    const xmlToSign = unsignedEnvioXml.replace(
      '<TmstFirmaEnv></TmstFirmaEnv>',
      `<TmstFirmaEnv>${tmstFirmaEnv}</TmstFirmaEnv>`
    );
    sig.computeSignature(xmlToSign, {
      location: {
        reference: `//*[local-name()='SetDTE']`,
        action: 'after'
      }
    });

    // Insertar solo la firma exterior y conservar SetDTE con los DTE ya firmados.
    const signature = formatSiiSignature(sig.getSignatureXml());
    const signedXml = xmlToSign.replace(
      /<\/SetDTE>(?=\s*<\/EnvioDTE>)/,
      () => `</SetDTE>\n${signature}`
    );
    return `<?xml version="1.0" encoding="ISO-8859-1"?>\n${signedXml}`;
  }

  public static verify(envioDteXml: string): boolean {
    try {
      const [set, signature, ...remaining] = findXmlFragments(
        envioDteXml, 'EnvioDTE/SetDTE', 'EnvioDTE/Signature'
      );
      if (set?.path !== 'EnvioDTE/SetDTE' || signature?.path !== 'EnvioDTE/Signature' || remaining.length) {
        return false;
      }
      const setId = readXmlAttribute(set.openingTag, 'ID');
      if (!setId) return false;

      const sig = new SignedXml({
        getCertFromKeyInfo: SignedXml.getCertFromKeyInfo
      });
      sig.idAttributes = ['ID', 'Id', 'id'];

      sig.loadSignature(envioDteXml.slice(signature.start, signature.end));
      const [reference, ...otherReferences] = sig.getReferences();
      return reference?.uri === `#${setId}` &&
        otherReferences.length === 0 && sig.checkSignature(envioDteXml);
    } catch {
      return false;
    }
  }

  public static validateSignatures(envioDteXml: string, referenceIds: readonly string[]): void {
    const expectedIds = new Set(referenceIds);
    if (expectedIds.size === 0 || expectedIds.size !== referenceIds.length) {
      throw new FiscalValidationError(
        'El EnvioDTE debe incluir referencias de Documento únicas para validar sus firmas'
      );
    }
    const fragments = findXmlFragments(envioDteXml, 'EnvioDTE/SetDTE/DTE');
    if (fragments.length !== expectedIds.size) {
      throw new FiscalValidationError(
        `El EnvioDTE contiene ${fragments.length} DTE, pero se recibieron ${expectedIds.size} facturas`
      );
    }
    for (const { start, end } of fragments) {
      const dteXml = envioDteXml.slice(start, end);
      const [document] = findXmlFragments(dteXml, 'DTE/Documento');
      const id = document && readXmlAttribute(document.openingTag, 'ID');
      if (!id || !expectedIds.delete(id)) {
        throw new FiscalValidationError('El EnvioDTE contiene un Documento sin referencia esperada o con ID duplicado');
      }
      if (!DteSigner.verify(dteXml, id)) {
        throw new FiscalValidationError(`El DTE con referencia ${id} no tiene una firma XMLDSig individual válida`);
      }
    }
    if (!EnvioDteBuilder.verify(envioDteXml)) {
      throw new FiscalValidationError('La firma XMLDSig del SetDTE no es válida');
    }
  }
}
