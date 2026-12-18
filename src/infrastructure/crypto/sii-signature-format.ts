import type { DigitalCertificate } from '../../domain/certificate/values/digital-certificate.vo.js';

export function formatSiiBase64(value: string): string {
  const base64 = value.replace(/[ \t\r\n]/g, '');
  return `\n${(base64.match(/.{1,76}/g) ?? []).join('\n')}\n`;
}

export function buildSiiKeyInfo(certificate: DigitalCertificate): string {
  const { modulus, exponent } = certificate.getModulusAndExponent();
  return [
    '',
    '<KeyValue>',
    '<RSAKeyValue>',
    `<Modulus>${formatSiiBase64(modulus)}</Modulus>`,
    `<Exponent>${formatSiiBase64(exponent)}</Exponent>`,
    '</RSAKeyValue>',
    '</KeyValue>',
    '<X509Data>',
    `<X509Certificate>${formatSiiBase64(certificate.getCleanCertificate())}</X509Certificate>`,
    '</X509Data>',
    ''
  ].join('\n');
}

export function formatSiiSignatureValue(xml: string): string {
  // SignatureValue is outside SignedInfo. Leave SignedInfo and its digest intact.
  return xml.replace(
    /<SignatureValue>([^<]+)<\/SignatureValue>/,
    (_, value: string) => `<SignatureValue>${formatSiiBase64(value)}</SignatureValue>`
  );
}

export function formatSiiSignature(xml: string): string {
  return formatSiiSignatureValue(xml)
    .replace(/(<Signature\b[^>]*>)(<SignedInfo>)/, '$1\n$2')
    .replace(/<\/SignedInfo><SignatureValue>/, '</SignedInfo>\n<SignatureValue>')
    .replace(/<\/SignatureValue><KeyInfo>/, '</SignatureValue>\n<KeyInfo>')
    .replace(/<\/KeyInfo><\/Signature>/, '</KeyInfo>\n</Signature>');
}
