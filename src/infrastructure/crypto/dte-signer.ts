import { SignedXml } from 'xml-crypto';
import { DigitalCertificate } from '../../domain/certificate/values/digital-certificate.vo.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';
import { formatSiiTimestamp, readSiiTimestamp } from '../xml/sii-timestamps.js';
import { findXmlFragments, readXmlAttribute } from '../xml/xml-fragments.js';
import { buildSiiKeyInfo, formatSiiSignature } from './sii-signature-format.js';

export class DteSigner {
  public static sign(
    dteXml: string,
    certificate: DigitalCertificate,
    docId: string
  ): string {
    const fragments = findXmlFragments(dteXml, 'DTE', 'DTE/Documento', 'DTE/Signature');
    const roots = fragments.filter(({ path }) => path === 'DTE');
    const [root] = roots;
    if (!root || roots.length !== 1) {
      throw new FiscalValidationError(
        'El XML del DTE no es válido para firmar'
      );
    }
    if (!docId) {
      throw new FiscalValidationError(
        'El ID del Documento a firmar es obligatorio'
      );
    }
    const documents = fragments.filter(({ path }) => path === 'DTE/Documento');
    if (documents.length !== 1 || readXmlAttribute(documents[0].openingTag, 'ID') !== docId) {
      throw new FiscalValidationError('El ID solicitado no corresponde al Documento del DTE');
    }
    const signatures = fragments.filter(({ path }) => path === 'DTE/Signature');
    if (signatures.length > 1) {
      throw new FiscalValidationError('El DTE contiene más de un nodo Signature');
    }

    // Las declaraciones del renderer sirven a la vista XSD. La firma usa
    // el mismo fragmento independiente que se extraerá del sobre.
    const rootTag = root.openingTag.replace(
      /\s+([\w:.-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g,
      (attribute, name: string) => name === 'xmlns' || name === 'xmlns:xsi' ? '' : attribute
    );
    const [placeholder] = signatures;
    const bodyStart = root.start + root.openingTag.length;
    const body = placeholder
      ? dteXml.slice(bodyStart, placeholder.start) + dteXml.slice(placeholder.end, root.end)
      : dteXml.slice(bodyStart, root.end);
    const cleanXml = (rootTag + body)
      .replace(/<\/Documento>\s*<\/DTE>/, '</Documento>\n</DTE>');

    // 2. Configurar SignedXml para DTE según normativa SII
    const sig = new SignedXml();
    sig.idAttributes = ['ID', 'Id', 'id'];
    sig.privateKey = certificate.privateKeyPem;
    sig.publicCert = certificate.certificatePem;
    sig.signatureAlgorithm = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
    sig.canonicalizationAlgorithm =
      'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

    // Referencia al Documento con C14N y SHA-1
    const documentXPath = "/*[local-name()='DTE']/*[local-name()='Documento']";
    sig.addReference({
      xpath: documentXPath,
      transforms: ['http://www.w3.org/TR/2001/REC-xml-c14n-20010315'],
      digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1'
    });

    sig.getKeyInfoContent = () => buildSiiKeyInfo(certificate);

    // 3. Fijar TmstFirma antes de calcular el digest de Documento.
    const tsted = readSiiTimestamp(cleanXml, 'TSTED');
    const tmstFirma = formatSiiTimestamp(new Date());
    if (tmstFirma < tsted) {
      throw new FiscalValidationError('TmstFirma no puede ser anterior a TSTED');
    }
    const signatureTimestamp = /<TmstFirma>[^<]*<\/TmstFirma>(?=\s*<\/Documento>)/;
    if (!signatureTimestamp.test(cleanXml)) {
      throw new FiscalValidationError('El XML del DTE no contiene TmstFirma en Documento');
    }
    const xmlToSign = cleanXml.replace(signatureTimestamp, `<TmstFirma>${tmstFirma}</TmstFirma>`);
    sig.computeSignature(xmlToSign, {
      location: {
        reference: documentXPath,
        action: 'after'
      }
    });

    // Insertar solo la firma para no volver a serializar Documento ni el CAF.
    const signature = formatSiiSignature(sig.getSignatureXml());
    const signedXmlContent = xmlToSign.replace(
      /<\/Documento>(?=\s*<\/DTE>)/,
      () => `</Documento>\n${signature}`
    );

    // 4. Restaurar declaración ISO-8859-1 requerida por el SII
    return `<?xml version="1.0" encoding="ISO-8859-1"?>\n${signedXmlContent}`;
  }

  public static verify(signedDteXml: string, referenceId?: string): boolean {
    try {
      const [document, signature, ...remaining] = findXmlFragments(
        signedDteXml, 'DTE/Documento', 'DTE/Signature'
      );
      if (document?.path !== 'DTE/Documento' || signature?.path !== 'DTE/Signature' || remaining.length) {
        return false;
      }
      const documentId = readXmlAttribute(document.openingTag, 'ID');
      if (!documentId || (referenceId !== undefined && documentId !== referenceId)) {
        return false;
      }

      const sig = new SignedXml({
        getCertFromKeyInfo: SignedXml.getCertFromKeyInfo
      });
      sig.idAttributes = ['ID', 'Id', 'id'];

      sig.loadSignature(signedDteXml.slice(signature.start, signature.end));
      const [reference, ...otherReferences] = sig.getReferences();
      return reference?.uri === `#${documentId}` &&
        otherReferences.length === 0 && sig.checkSignature(signedDteXml);
    } catch {
      return false;
    }
  }
}
