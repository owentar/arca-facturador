/**
 * Que binario de openssl usar.
 *
 * Por defecto, `openssl` del PATH. En macOS eso es LibreSSL y no OpenSSL, que
 * son implementaciones distintas — pero se verifico sobre LibreSSL 3.3.6
 * (macOS 26.2) que los comandos que usa el facturador funcionan todos:
 * `genrsa`, `req -new -subj`, `cms -sign -nodetach -outform DER`,
 * `x509 -modulus`, `rsa -modulus` y `x509 -subject`. El CMS que firma pasa
 * `cms -verify`.
 *
 * Lo unico que cambia es el formato del subject que imprime `x509 -subject`
 * (`/C=AR/O=.../serialNumber=CUIT N` en LibreSSL contra `C=AR, O=..., ...` en
 * OpenSSL 3), y `cuitDeCertificado` lee los dos.
 *
 * ARCA_OPENSSL queda como valvula de escape: si alguien tiene una version que
 * no sirve, apunta a otra sin tocar el codigo.
 */
export function openssl(): string {
  return process.env.ARCA_OPENSSL?.trim() || 'openssl';
}
