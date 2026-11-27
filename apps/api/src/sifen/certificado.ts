import forge from 'node-forge';

export interface Certificado {
  privateKeyPem: string;
  certPem: string;
  titular: string;
  vence: Date;
}

/** Lee un archivo PKCS#12 (.p12/.pfx) y devuelve llave privada y certificado en PEM. */
export function cargarCertificado(p12: Buffer, password: string): Certificado {
  let pkcs12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn1 = forge.asn1.fromDer(p12.toString('binary'));
    pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, password);
  } catch {
    throw new Error('No se pudo abrir el certificado: archivo o contraseña incorrectos');
  }

  const keyBags =
    pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ??
    pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ??
    [];
  const certBags = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const key = keyBags[0]?.key;
  if (!key) throw new Error('El certificado no contiene llave privada');

  // Elegir el certificado cuya llave pública corresponde a la privada (no la CA).
  const rsaKey = key as forge.pki.rsa.PrivateKey;
  const cert =
    certBags
      .map((b) => b.cert)
      .find((c) => c && (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(rsaKey.n)) ?? certBags[0]?.cert;
  if (!cert) throw new Error('El archivo no contiene certificado');

  const cn = cert.subject.getField('CN')?.value as string | undefined;
  return {
    privateKeyPem: forge.pki.privateKeyToPem(key),
    certPem: forge.pki.certificateToPem(cert),
    titular: cn ?? 'Desconocido',
    vence: cert.validity.notAfter,
  };
}

/**
 * Genera un certificado autofirmado SOLO PARA DESARROLLO.
 * Sirve para probar firma, QR y KuDE localmente; SIFEN lo rechazará.
 */
export function generarCertificadoDesarrollo(titular: string, password: string): Buffer {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(8));
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 3600 * 1000);
  const attrs = [
    { name: 'commonName', value: titular },
    { name: 'countryName', value: 'PY' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');
}
