import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { SignedXml } from 'xml-crypto';
import { EnvioDteBuilder } from './envio-dte-builder.js';
import { DteSigner } from '../crypto/dte-signer.js';
import { buildSiiKeyInfo } from '../crypto/sii-signature-format.js';
import { DigitalCertificate } from '../../domain/certificate/values/digital-certificate.vo.js';
import { createEphemeralCertificate } from '../crypto/test-cert-helper.js';
import { Invoice } from '../../domain/dte/entities/invoice.entity.js';
import { Issuer } from '../../domain/dte/entities/issuer.entity.js';
import { Receiver } from '../../domain/dte/entities/receiver.entity.js';
import { InvoiceItem } from '../../domain/dte/entities/invoice-item.entity.js';
import { Rut } from '../../domain/shared/rut.vo.js';
import { Money } from '../../domain/shared/money.vo.js';
import { Caf } from '../../domain/folio/entities/caf.entity.js';
import { TipoDte } from '../../domain/dte/values/dte-type.vo.js';
import { TedSigner } from '../crypto/ted-signer.js';
import { DteXmlRenderer } from './dte-xml-renderer.js';
import { XsdValidator } from './xsd-validator.js';
import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';

describe('EnvioDteBuilder', () => {
  const originalCaf = [
    "<CAF version='1.0'>",
    '    <DA><RE>76123456-0</RE><RS>RUT</RS><TD>33</TD><RNG><D>1</D><H>500</H></RNG><FA>2026-09-03</FA><RSAPK><M>0a4O</M><E>Aw==</E></RSAPK><IDK>100</IDK></DA>',
    '  <FRMA algoritmo="SHA1withRSA">g1AQX0sy8NJugX52k2hTJEZAE9Cuul6pqYBdFxj1N17umW7zG/hAavCALKByHzdYAfZ3LhGTXCai5zNxOo4lDQ==</FRMA>',
    '</CAF>'
  ].join('\r\n');
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const exentaKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  const exentaPublic = exentaKeys.publicKey.export({ format: 'jwk' });
  const modulus = Buffer.from(exentaPublic.n!, 'base64url').toString('base64');
  const exponent = Buffer.from(exentaPublic.e!, 'base64url').toString('base64');

  const getSignedDte = (
    folio = 101,
    tipoDte = TipoDte.facturaElectronica()
  ): { signedDteXml: string; cert: DigitalCertificate; docId: string } => {
    const inv = Invoice.createDraft({
      tenantId: 'tenant-envio',
      tipoDte,
      fechaEmision: new Date('2026-09-03'),
      emisor: Issuer.create({
        rut: Rut.of('76123456-0'),
        razonSocial: 'Emisor SpA',
        giro: 'Servicios de TI',
        actividadEconomica: 620100,
        direccion: 'Calle Central 123',
        comuna: 'Santiago'
      }),
      receptor: Receiver.create({
        rut: Rut.of('6-K'),
        razonSocial: 'Receptor SA',
        giro: 'Comercio',
        direccion: 'Calle Test 456',
        comuna: 'Santiago'
      }),
      items: [
        InvoiceItem.create({
          linea: 1,
          nombre: 'Consultoría Tecnológica',
          esExento: tipoDte.isFacturaExenta(),
          cantidad: Money.fromInteger(1),
          precioUnitario: Money.fromInteger(25000)
        })
      ]
    });

    inv.assignFolio(folio);

    const caf = Caf.create({
      tenantId: 'tenant-envio',
      tipoDte,
      rangoDesde: 1,
      rangoHasta: 500,
      clavePrivadaPem: tipoDte.isFacturaExenta()
        ? exentaKeys.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
        : privateKey,
      cafXml: tipoDte.isFacturaExenta()
        ? '<CAF version="1.0"><DA><RE>76123456-0</RE><RS>PRUEBA EXENTA</RS><TD>34</TD>' +
          '<RNG><D>1</D><H>500</H></RNG><FA>2026-09-03</FA>' +
          `<RSAPK><M>${modulus}</M><E>${exponent}</E>` +
          '</RSAPK><IDK>100</IDK></DA><FRMA algoritmo="SHA1withRSA">AQAB</FRMA></CAF>'
        : originalCaf,
      fechaAutorizacion: new Date('2026-09-03'),
      rutEmisor: Rut.of('76123456-0'),
      activo: true
    });

    const ted = TedSigner.generateAndSign(inv, caf);
    inv.stampTed(ted.rawXml);

    const dteXml = DteXmlRenderer.render(inv);
    inv.setDteXml(dteXml);

    const ephem = createEphemeralCertificate('pass123', '15123456-9');
    const cert = DigitalCertificate.create({
      rutTitular: Rut.of(ephem.rutTitular),
      privateKeyPem: ephem.privateKeyPem,
      certificatePem: ephem.certificatePem,
      validFrom: new Date(Date.now() - 1000 * 60 * 60),
      validTo: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365)
    });

    const docId = `F${inv.folio}T${inv.tipoDte.code}`;
    const signedDteXml = DteSigner.sign(dteXml, cert, docId);
    inv.sign(signedDteXml);

    return { signedDteXml, cert, docId };
  };

  it('valida XSD, TED y firmas independientes para una factura 34 con CAF sintético', async () => {
    const { signedDteXml, cert, docId } = getSignedDte(17, TipoDte.of(34));
    const envio = EnvioDteBuilder.buildAndSign([signedDteXml], cert, {
      rutEmisor: Rut.of('76123456-0'),
      rutEnvia: Rut.of('15123456-9'),
      fchResol: '2026-09-01',
      nroResol: 0,
      tipoDte: 34
    });
    expect(docId).toBe('F17T34');
    expect(envio).toContain('<TpoDTE>34</TpoDTE>');
    expect(signedDteXml).toContain('<TipoDTE>34</TipoDTE>');
    expect(signedDteXml).toMatch(/<TD>34<\/TD>\s*<F>17<\/F>/);
    expect(signedDteXml).toContain('<MNT>25000</MNT>');
    expect(signedDteXml).toContain('<MntExe>25000</MntExe>');
    expect(signedDteXml).toContain('<MntTotal>25000</MntTotal>');
    expect(signedDteXml).not.toMatch(/<(MntNeto|TasaIVA|IVA|IndExe)>/);
    const fragment = signedDteXml.slice(signedDteXml.indexOf('<DTE ')).trimEnd();
    expect(fragment.startsWith('<DTE version="1.0">')).toBe(true);
    expect(envio).toContain(fragment);
    const rsa = fragment.match(/<RSAPK><M>([^<]+)<\/M><E>([^<]+)<\/E><\/RSAPK>/)!;
    expect(TedSigner.verify(fragment, TedSigner.convertModulusExponentToPem(rsa[1], rsa[2]))).toBe(true);
    expect(DteSigner.verify(fragment, docId)).toBe(true);
    expect(() => EnvioDteBuilder.validateSignatures(envio, [docId])).not.toThrow();
    expect((await XsdValidator.validateSignedDte(signedDteXml)).errors).toEqual([]);
    expect((await XsdValidator.validateEnvioDte(envio)).errors).toEqual([]);
  });

  it('debe construir el sobre EnvioDTE con Carátula, SetDTE y firma XMLDSig válida', () => {
    const { signedDteXml, cert, docId } = getSignedDte(101);
    const signedDteWithWhitespace = signedDteXml.replace(
      '</DTE>',
      '\n<!-- <DTE version="1.0"></DTE> -->\n  </DTE>'
    );

    const envioXml = EnvioDteBuilder.buildAndSign(
      [signedDteWithWhitespace],
      cert,
      {
        rutEmisor: Rut.of('76123456-0'),
        rutEnvia: Rut.of('15123456-9'),
        rutReceptor: Rut.of('60803000-K'),
        fchResol: '2026-09-01',
        nroResol: 80
      }
    );

    expect(envioXml).toBeDefined();
    expect(envioXml).toContain('<?xml version="1.0" encoding="ISO-8859-1"?>');
    expect(envioXml).toContain('<EnvioDTE');
    expect(envioXml).toContain('<SetDTE ID="SetDoc">');
    expect(envioXml).toContain('<DTE version="1.0">');
    expect(envioXml).not.toMatch(/<DTE\b[^>]*\bxmlns/);
    expect(envioXml).toContain('\n  </DTE>');
    expect(envioXml).toContain('<Caratula version="1.0">');
    expect(envioXml).toContain('<RutEmisor>76123456-0</RutEmisor>');
    expect(envioXml).toContain('<RutEnvia>15123456-9</RutEnvia>');
    expect(envioXml).toContain('<RutReceptor>60803000-K</RutReceptor>');
    expect(envioXml).toContain('<FchResol>2026-09-01</FchResol>');
    expect(envioXml).toContain('<NroResol>80</NroResol>');
    expect(envioXml).toContain('<TpoDTE>33</TpoDTE>');
    expect(envioXml).toContain('<NroDTE>1</NroDTE>');
    expect(envioXml).toContain('<Reference URI="#SetDoc">');
    expect(envioXml).toMatch(/<KeyValue>\s*<RSAKeyValue>/);
    expect(envioXml).toMatch(/<X509Data>\s*<X509Certificate>/);

    // Verificar firma criptográfica de EnvioDTE sobre el SetDTE (#SetDoc)
    const isValid = EnvioDteBuilder.verify(envioXml);
    expect(isValid).toBe(true);
    expect(() => EnvioDteBuilder.validateSignatures(envioXml, [docId])).not.toThrow();
    expect(envioXml).toContain(signedDteWithWhitespace.slice(signedDteWithWhitespace.indexOf('<DTE ')));
    expect(signedDteXml).toContain(originalCaf);
    expect(envioXml).toContain(originalCaf);
    const signatureValues = [...envioXml.matchAll(/<SignatureValue>([^<]+)<\/SignatureValue>/g)];
    expect(signatureValues).toHaveLength(2);
    expect(signatureValues.every(([, value]) => value.trim().split('\n').every((line) => line.length <= 76)))
      .toBe(true);
    const dteSignature = signedDteXml.match(/<Signature\b[\s\S]*?<\/Signature>/)?.[0];
    expect(dteSignature).toBeDefined();
    expect(envioXml).toContain(dteSignature!);

    // Alterar el contenido dentro de SetDTE debe invalidar la firma del sobre
    const tamperedXml = envioXml.replace(
      'Consultoría Tecnológica',
      'Consultoría Modificada'
    );
    expect(EnvioDteBuilder.verify(tamperedXml)).toBe(false);
  });

  it('debe verificar cada firma DTE anidada en un sobre con varios documentos', () => {
    const first = getSignedDte(201);
    const second = getSignedDte(202);
    const envioXml = EnvioDteBuilder.buildAndSign(
      [first.signedDteXml, second.signedDteXml],
      first.cert,
      {
        rutEmisor: Rut.of('76123456-0'),
        rutEnvia: Rut.of('15123456-9'),
        fchResol: '2026-09-01',
        nroResol: 80
      }
    );

    expect(() => EnvioDteBuilder.validateSignatures(envioXml, [second.docId, first.docId])).not.toThrow();
    expect(() => EnvioDteBuilder.validateSignatures(envioXml, [first.docId])).toThrow(FiscalValidationError);
    expect(() => EnvioDteBuilder.validateSignatures(envioXml, [first.docId, 'F999T33'])).toThrow(FiscalValidationError);
    expect(EnvioDteBuilder.verify(envioXml)).toBe(true);
  });

  it('debe bloquear el patrón del folio 92: firma individual válida solo con la herencia del sobre', () => {
    const { signedDteXml, cert, docId } = getSignedDte(92);
    const root = '<DTE version="1.0">';
    const rootWithNamespaces = '<DTE xmlns="http://www.sii.cl/SiiDte" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="1.0">';
    const originalSignature = /<Signature\b[\s\S]*?<\/Signature>/;
    const legacyInput = signedDteXml.replace(originalSignature, '').replace(root, rootWithNamespaces);
    const c14n = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
    const legacySigner = new SignedXml({
      privateKey: cert.privateKeyPem,
      canonicalizationAlgorithm: c14n,
      signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
    });
    legacySigner.getKeyInfoContent = () => buildSiiKeyInfo(cert);
    legacySigner.addReference({
      xpath: `//*[@ID='${docId}']`,
      transforms: [c14n],
      digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1'
    });
    legacySigner.computeSignature(legacyInput);
    const legacySignature = legacySigner.getSignatureXml();
    const legacyDte = signedDteXml.replace(originalSignature, () => legacySignature);
    const options = {
      rutEmisor: Rut.of('76123456-0'),
      rutEnvia: Rut.of('15123456-9'),
      fchResol: '2026-09-01',
      nroResol: 0
    };
    const rejectedEnvelope = EnvioDteBuilder.buildAndSign([legacyDte], cert, options);

    const previousVerifier = new SignedXml({ publicCert: cert.certificatePem });
    previousVerifier.loadSignature(legacySignature);
    expect(previousVerifier.checkSignature(rejectedEnvelope)).toBe(true);
    expect(EnvioDteBuilder.verify(rejectedEnvelope)).toBe(true);
    expect(DteSigner.verify(legacyDte.replace(root, rootWithNamespaces), docId)).toBe(true);
    expect(DteSigner.verify(legacyDte, docId)).toBe(false);
    expect(() => EnvioDteBuilder.validateSignatures(rejectedEnvelope, [docId])).toThrow(
      `El DTE con referencia ${docId} no tiene una firma XMLDSig individual válida`
    );

    const fixedEnvelope = EnvioDteBuilder.buildAndSign([signedDteXml], cert, options);
    expect(DteSigner.verify(signedDteXml, docId)).toBe(true);
    expect(() => EnvioDteBuilder.validateSignatures(fixedEnvelope, [docId])).not.toThrow();
  });

  it('debe generar un sobre que valida contra el esquema EnvioDTE_v10.xsd', async () => {
    const { signedDteXml, cert } = getSignedDte(104);

    const envioXml = EnvioDteBuilder.buildAndSign([signedDteXml], cert, {
      rutEmisor: Rut.of('76123456-0'),
      rutEnvia: Rut.of('15123456-9'),
      rutReceptor: Rut.of('60803000-K'),
      fchResol: '2026-09-01',
      nroResol: 0
    });

    const validation = await XsdValidator.validateEnvioDte(envioXml);
    expect(validation.errors).toEqual([]);
    expect(validation.isValid).toBe(true);
  });

  it('debe rechazar una hora de firma del sobre anterior a la del DTE', () => {
    const { signedDteXml, cert } = getSignedDte(104);

    expect(() => EnvioDteBuilder.buildAndSign([signedDteXml], cert, {
      rutEmisor: Rut.of('76123456-0'),
      rutEnvia: Rut.of('15123456-9'),
      fchResol: '2026-09-01',
      nroResol: 0,
      tmstFirmaEnv: new Date('2026-01-02T12:00:00Z')
    })).toThrow('El envío requiere TSTED <= TmstFirma <= TmstFirmaEnv');
  });

  it('debe rechazar la construcción si no se entregan DTEs', () => {
    const { cert } = getSignedDte(102);

    expect(() =>
      EnvioDteBuilder.buildAndSign([], cert, {
        rutEmisor: Rut.of('76123456-0'),
        rutEnvia: Rut.of('15123456-9'),
        fchResol: '2026-09-01',
        nroResol: 80
      })
    ).toThrow(FiscalValidationError);
  });

  it('debe rechazar la construcción si faltan fchResol y nroResol en la carátula', () => {
    const { signedDteXml, cert } = getSignedDte(103);

    expect(() =>
      EnvioDteBuilder.buildAndSign([signedDteXml], cert, {
        rutEmisor: Rut.of('76123456-0'),
        rutEnvia: Rut.of('15123456-9')
      } as any)
    ).toThrow(FiscalValidationError);
  });
});
