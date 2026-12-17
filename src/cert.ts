import { execFileSync } from 'node:child_process';
import { openssl } from './openssl.ts';

// El certificado decide con que CUIT firma el WSAA, y la config decide con que
// CUIT se emite (Auth.Cuit). Son dos datos distintos que tienen que coincidir.
//
// ARCA deberia rechazar la combinacion cruzada, pero no alcanza con confiar en
// eso: el dia que un CUIT tenga delegacion sobre el otro (que es como facturan
// los estudios contables) ARCA la aceptaria sin chistar. El unico control que
// no depende de como este configurado ARCA es este, local y previo al envio.

/**
 * Lee el CUIT de la linea de subject que imprime `openssl x509 -noout -subject`.
 *
 * Se separa de la llamada a openssl para poder probarla: el formato del subject
 * depende de la implementacion, y hay tres en circulacion.
 *
 *   OpenSSL 3        subject=C=AR, O=X, serialNumber=CUIT 20123456786
 *   OpenSSL 3 (sep)  subject=C = AR, O = X, serialNumber = CUIT 20123456786
 *   LibreSSL 3.3.6   subject= /C=AR/O=X/serialNumber=CUIT 20123456786
 *
 * ARCA exige serialNumber con el prefijo literal "CUIT", asi que se busca el
 * campo y despues los digitos, sin depender del separador ni del espaciado.
 */
export function cuitDeSubject(subject: string): string | null {
  const campo = /serialNumber\s*=\s*(?:CUIT\s*)?(\d{11})/i.exec(subject);
  return campo?.[1] ?? null;
}

/** CUIT que ARCA puso en el certificado, o null si el subject no lo declara. */
export function cuitDeCertificado(certPath: string): string | null {
  const subject = execFileSync(openssl(), ['x509', '-noout', '-subject', '-in', certPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
  return cuitDeSubject(subject);
}

const cache = new Map<string, string | null>();

function cuitCacheado(certPath: string): string | null {
  if (!cache.has(certPath)) cache.set(certPath, cuitDeCertificado(certPath));
  return cache.get(certPath) ?? null;
}

/**
 * Corta si el certificado no es del CUIT que va a facturar.
 *
 * Falla cerrada: un subject del que no se puede leer el CUIT tampoco se acepta,
 * porque "no se pudo verificar" y "esta bien" no son lo mismo. openssl ya es
 * requisito para tener un certificado, asi que esto no agrega una dependencia.
 */
export function verificarCuitDelCertificado(certPath: string, cuitEmisor: string, perfil?: string): void {
  let delCert: string | null;
  try {
    delCert = cuitCacheado(certPath);
  } catch (e) {
    throw new Error(
      `No pude leer el CUIT del certificado ${certPath}: ${e instanceof Error ? e.message : String(e)}\n` +
        'Sin eso no se puede verificar que el certificado sea del emisor, y no se emite a ciegas.',
    );
  }

  if (delCert === null) {
    throw new Error(
      `El certificado ${certPath} no declara un CUIT en su subject (serialNumber).\n` +
        'No parece un certificado emitido por ARCA. Revisá que sea el .crt que bajaste de\n' +
        '"Administracion de Certificados Digitales" y no otro archivo.',
    );
  }

  if (delCert !== cuitEmisor) {
    const cual = perfil ? ` del perfil "${perfil}"` : '';
    throw new Error(
      `El certificado no es del emisor${cual}.\n\n` +
        `  Certificado  ${certPath}\n` +
        `               emitido para el CUIT ${delCert}\n` +
        `  Emisor       CUIT ${cuitEmisor}\n\n` +
        'Cada emisor tiene que usar su propio certificado: con este se firmaria a nombre\n' +
        `de ${delCert} una factura de ${cuitEmisor}. No se envio nada a ARCA.\n` +
        'Corré `arca setup` para apuntar el certificado correcto.',
    );
  }
}

/** Para los tests: el cache es por proceso y por ruta. */
export function limpiarCacheDeCertificados(): void {
  cache.clear();
}
