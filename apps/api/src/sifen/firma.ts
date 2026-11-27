import { SignedXml } from 'xml-crypto';
import type { Certificado } from './certificado.js';

const ALG = {
  c14n: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  enveloped: 'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
  rsaSha256: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  sha256: 'http://www.w3.org/2001/04/xmlenc#sha256',
};

/**
 * Firma (XMLDSig enveloped, RSA-SHA256) el elemento con nombre `elemento`
 * (DE para documentos, rEve para eventos). La firma queda como hermano siguiente.
 */
export function firmarXml(xml: string, cert: Certificado, elemento: 'DE' | 'rEve' = 'DE') {
  const sig = new SignedXml({
    privateKey: cert.privateKeyPem,
    publicCert: cert.certPem,
    signatureAlgorithm: ALG.rsaSha256,
    canonicalizationAlgorithm: ALG.c14n,
  });
  const xpath = `//*[local-name(.)='${elemento}']`;
  sig.addReference({
    xpath,
    digestAlgorithm: ALG.sha256,
    transforms: [ALG.enveloped, ALG.c14n],
  });
  sig.computeSignature(xml, { location: { reference: xpath, action: 'after' } });
  const firmado = sig.getSignedXml();
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(firmado)?.[1];
  if (!digest) throw new Error('No se encontró DigestValue en la firma');
  return { xml: firmado, digestValue: digest };
}

/** Verifica la firma de un XML (útil para pruebas). */
export function verificarFirma(xml: string, certPem: string): boolean {
  const signature = /<Signature[\s\S]*?<\/Signature>/.exec(xml)?.[0];
  if (!signature) return false;
  const v = new SignedXml({ publicCert: certPem });
  v.loadSignature(signature);
  // gCamFuFD se agrega después de firmar y no forma parte de la referencia
  return v.checkSignature(xml);
}
