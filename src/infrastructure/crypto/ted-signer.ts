import crypto from 'node:crypto';
import { formatSiiDate, formatSiiTimestamp } from '../xml/sii-timestamps.js';
import { findNonLatin1CodePoint } from '../xml/xml-encoding.js';
import { formatSiiBase64 } from './sii-signature-format.js';
import { Invoice } from '../../domain/dte/entities/invoice.entity.js';
import { Caf } from '../../domain/folio/entities/caf.entity.js';
import { Ted } from '../../domain/dte/values/ted.vo.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';

export class TedSigner {
  public static generateAndSign(
    invoice: Invoice,
    caf: Caf,
    customTimestamp?: Date
  ): Ted {
    if (!invoice.folio || invoice.folio <= 0) {
      throw new FiscalValidationError(
        'No se puede generar TED sin un folio asignado'
      );
    }
    if (invoice.items.length === 0) {
      throw new FiscalValidationError(
        'No se puede generar TED sin al menos un ítem'
      );
    }

    const re = invoice.emisor.rut.toCanonical();
    const td = invoice.tipoDte.code.toString();
    const f = invoice.folio.toString();
    const fe = formatSiiDate(invoice.fechaEmision);
    const rr = invoice.receptor.rut.toCanonical();
    const rsr = TedSigner.escapeXml(invoice.receptor.razonSocial.slice(0, 40));
    const mnt = invoice.totales.getTotalClp().toString();
    const it1 = TedSigner.escapeXml(invoice.items[0].nombre.slice(0, 40));
    const tsted = formatSiiTimestamp(customTimestamp ?? new Date());

    const ddXml = [
      '<DD>',
      `<RE>${re}</RE>`, `<TD>${td}</TD>`, `<F>${f}</F>`, `<FE>${fe}</FE>`,
      `<RR>${rr}</RR>`, `<RSR>${rsr}</RSR>`, `<MNT>${mnt}</MNT>`, `<IT1>${it1}</IT1>`,
      caf.cafXml,
      `<TSTED>${tsted}</TSTED>`,
      '</DD>'
    ].join('\n');

    // El timbre firma el DD sin indentación, en la codificación del archivo DTE.
    const signer = crypto.createSign('RSA-SHA1');
    signer.update(TedSigner.getSigningBytes(ddXml));
    const signature = signer.sign(caf.clavePrivadaPem, 'base64');

    const rawXml = `<TED version="1.0">\n${ddXml}\n` +
      `<FRMT algoritmo="SHA1withRSA">${formatSiiBase64(signature)}</FRMT>\n</TED>`;

    return Ted.create({
      rawXml,
      ddXml,
      tsted,
      signature,
      algoritmo: 'SHA1withRSA'
    });
  }

  public static verify(tedXml: string, publicKeyPem: string): boolean {
    const ddMatch = tedXml.match(/<DD[\s\S]*?<\/DD>/i);
    if (!ddMatch) {
      return false;
    }
    const ddXml = ddMatch[0];

    const frmtMatch = tedXml.match(/<FRMT[\s\S]*?>([\s\S]*?)<\/FRMT>/i);
    if (!frmtMatch) {
      return false;
    }
    const signatureBase64 = frmtMatch[1].replace(/\s+/g, '');

    try {
      const verifier = crypto.createVerify('RSA-SHA1');
      verifier.update(TedSigner.getSigningBytes(ddXml));
      return verifier.verify(publicKeyPem, signatureBase64, 'base64');
    } catch {
      return false;
    }
  }

  public static convertModulusExponentToPem(
    modulusBase64: string,
    exponentBase64: string
  ): string {
    const toBase64Url = (b64: string): string =>
      b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    const keyObject = crypto.createPublicKey({
      key: {
        kty: 'RSA',
        n: toBase64Url(modulusBase64.trim()),
        e: toBase64Url(exponentBase64.trim())
      },
      format: 'jwk'
    });

    return keyObject.export({ type: 'spki', format: 'pem' }).toString();
  }

  private static getSigningBytes(ddXml: string): Buffer {
    // A.2.4: quitar declaraciones de namespace y blancos entre tags solo para firmar.
    const xmlTag = /<\/?[A-Za-z_][\w:.-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
    const withoutNamespaces = ddXml.replace(xmlTag, (tag) => tag.replace(
      /("[^"]*"|'[^']*')|[ \t\r\n]+xmlns(?::[\w.-]+)?[ \t\r\n]*=[ \t\r\n]*(?:"[^"]*"|'[^']*')/g,
      (_, quotedValue?: string) => quotedValue ?? ''
    ));
    const normalized = withoutNamespaces.replace(
      /(<\/?[A-Za-z_][\w:.-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>)[ \t\r\n]+(?=<([/]?)[A-Za-z_])/g,
      (match, tag: string, nextTagCloses: string) =>
        nextTagCloses && !tag.startsWith('</') && !tag.endsWith('/>') ? match : tag
    );
    if (findNonLatin1CodePoint(normalized) !== undefined) {
      throw new FiscalValidationError('El TED contiene caracteres no representables en ISO-8859-1');
    }
    return Buffer.from(normalized, 'latin1');
  }

  private static escapeXml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }
}
