import tls from 'node:tls';

/**
 * Lista de cifrados con la que se habla con ARCA.
 *
 * Los servidores de produccion negocian DHE con un grupo de 1024 bits y OpenSSL
 * 3 los rechaza por su nivel de seguridad por defecto, que exige 2048:
 *
 *   ERR_SSL_DH_KEY_TOO_SMALL ... tls_process_ske_dhe:dh key too small
 *
 * Los mismos servidores soportan ECDHE sobre P-256, asi que se restringe la
 * lista a ECDHE en vez de bajar el nivel de seguridad con @SECLEVEL=1: la
 * conexion conserva forward secrecy y no se habilita ningun cifrado debil.
 *
 * Excluir DHE y nada mas no alcanza. El cifrado lo elige el servidor y, con la
 * lista por defecto menos DHE, se queda con RSA estatico (AES256-GCM-SHA384
 * sin intercambio efimero), que es peor que lo que se queria evitar.
 *
 * No toca TLS 1.3, cuyas suites se configuran por separado y quedan intactas.
 */
export const CIFRADOS_ARCA = 'ECDHE';

/** Se aplica al proceso entero: lo unico que este CLI consulta es ARCA. */
export function ajustarCifradosTls(): void {
  tls.DEFAULT_CIPHERS = CIFRADOS_ARCA;
}
