import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { XMLParser } from 'fast-xml-parser';
import { llamarSoap, SoapError, esc } from './soap.ts';
import { ENDPOINTS, NS } from './tables.ts';
import { leerTicket, guardarTicket } from './store.ts';
import { configDe, perfilActual } from './config.ts';
import { verificarCuitDelCertificado } from './cert.ts';
import { openssl } from './openssl.ts';
import type { Config, Entorno, TicketAcceso } from './types.ts';

// WSAA: Web Service de Autenticacion y Autorizacion.
//
// El flujo es: se arma un Ticket de Requerimiento de Acceso (TRA) en XML, se lo
// firma con el certificado emitido por ARCA produciendo un CMS/PKCS#7, se manda
// ese CMS en base64 al metodo loginCms, y se recibe un Ticket de Acceso (TA)
// con token y sign que valen 12 horas.
//
// Dos cosas que hacen fallar esto de maneras confusas:
//
//  1. ARCA rechaza un TRA cuyo uniqueId ya fue usado, y tambien rechaza pedir un
//     TA nuevo mientras el anterior sigue vigente ("El CEE ya posee un TA valido
//     para el acceso al WSN solicitado"). Por eso el TA se cachea en disco y solo
//     se renueva cuando esta por vencer.
//  2. El reloj de la maquina importa. Si generationTime queda en el futuro
//     respecto del servidor de ARCA, el TRA se rechaza. Se usa un margen de 10
//     minutos para atras.

const SERVICIOS = {
  wsfev1: 'wsfe',
  wsfex: 'wsfex',
  // El padron se llamaba ws_sr_padron_a5 y fue renombrado; el endpoint quedo
  // igual pero el ticket hay que pedirlo con el nombre nuevo.
  padron: 'ws_sr_constancia_inscripcion',
} as const;
export type Servicio = keyof typeof SERVICIOS;

/** Margen antes del vencimiento real con el que decidimos renovar. */
const MARGEN_RENOVACION_MS = 10 * 60 * 1000;

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });

/** Fecha en el formato ISO-8601 con offset que espera el WSAA. */
function isoConOffset(fecha: Date): string {
  const pad = (n: number, largo = 2) => String(Math.abs(n)).padStart(largo, '0');
  const offsetMin = -fecha.getTimezoneOffset();
  const signo = offsetMin >= 0 ? '+' : '-';
  return (
    `${fecha.getFullYear()}-${pad(fecha.getMonth() + 1)}-${pad(fecha.getDate())}` +
    `T${pad(fecha.getHours())}:${pad(fecha.getMinutes())}:${pad(fecha.getSeconds())}` +
    `${signo}${pad(Math.trunc(offsetMin / 60))}:${pad(offsetMin % 60)}`
  );
}

function armarTRA(servicio: string): string {
  const ahora = Date.now();
  const generacion = new Date(ahora - 10 * 60 * 1000);
  const expiracion = new Date(ahora + 10 * 60 * 1000);
  // uniqueId debe ser unico por TRA y entra en un uint32.
  const uniqueId = Math.floor(ahora / 1000) % 4_294_967_295;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<loginTicketRequest version="1.0">' +
    '<header>' +
    `<uniqueId>${uniqueId}</uniqueId>` +
    `<generationTime>${isoConOffset(generacion)}</generationTime>` +
    `<expirationTime>${isoConOffset(expiracion)}</expirationTime>` +
    '</header>' +
    `<service>${esc(servicio)}</service>` +
    '</loginTicketRequest>'
  );
}

/**
 * Firma el TRA como CMS adjunto (`-nodetach`: el contenido viaja dentro del
 * sobre firmado, que es lo que espera el WSAA) y lo devuelve en base64.
 *
 * Se delega a openssl en vez de firmar en JS: es la misma herramienta con la
 * que se genero el CSR, no agrega dependencias y evita reimplementar PKCS#7.
 */
function firmarCms(tra: string, certPath: string, keyPath: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'arca-tra-'));
  const rutaTra = join(dir, 'tra.xml');
  try {
    writeFileSync(rutaTra, tra, { mode: 0o600 });
    const der = execFileSync(
      openssl(),
      ['cms', '-sign', '-in', rutaTra, '-signer', certPath, '-inkey', keyPath, '-nodetach', '-outform', 'DER'],
      { maxBuffer: 8 * 1024 * 1024 },
    );
    return der.toString('base64');
  } catch (e) {
    const detalle = e instanceof Error && 'stderr' in e ? String((e as any).stderr).trim() : '';
    throw new Error(
      `No se pudo firmar el TRA con openssl.\n` +
        `  certificado: ${certPath}\n  clave: ${keyPath}\n` +
        (detalle ? `  openssl dijo: ${detalle}\n` : '') +
        `Revisá que el certificado corresponda a esa clave privada:\n` +
        `  openssl x509 -noout -modulus -in ${certPath} | openssl md5\n` +
        `  openssl rsa  -noout -modulus -in ${keyPath}  | openssl md5\n` +
        `Los dos hashes tienen que coincidir.`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parsearTA(xml: string): TicketAcceso {
  const doc = parser.parse(xml) as any;
  const cred = doc?.loginTicketResponse?.credentials;
  const expiracion = doc?.loginTicketResponse?.header?.expirationTime;
  if (!cred?.token || !cred?.sign) {
    throw new Error(`El WSAA respondio un TA que no se pudo interpretar:\n${xml.slice(0, 500)}`);
  }
  return { token: String(cred.token), sign: String(cred.sign), expiracion: String(expiracion ?? '') };
}

function vigente(ticket: TicketAcceso | null): ticket is TicketAcceso {
  if (!ticket?.expiracion) return false;
  const vence = Date.parse(ticket.expiracion);
  if (!Number.isFinite(vence)) return false;
  return vence - Date.now() > MARGEN_RENOVACION_MS;
}

/**
 * Devuelve un ticket de acceso valido para el servicio pedido, reusando el
 * cacheado mientras siga vigente.
 */
export async function obtenerTicket(
  config: Config,
  entorno: Entorno,
  servicio: Servicio,
  opciones: { forzar?: boolean } = {},
): Promise<TicketAcceso> {
  const nombreServicio = SERVICIOS[servicio];

  // El certificado es el del entorno pedido, no el de la config global.
  const { certPath, keyPath } = configDe(config, entorno);

  // Antes que nada, incluso antes de mirar el cache: un ticket cacheado se pudo
  // haber sacado con el certificado equivocado, y reusarlo lo perpetuaria.
  // Este es el unico lugar por el que pasa todo lo que habla con ARCA.
  verificarCuitDelCertificado(certPath, config.cuit, perfilActual());

  if (!opciones.forzar) {
    const cacheado = leerTicket(entorno, nombreServicio);
    if (vigente(cacheado)) return cacheado;
  }

  const tra = armarTRA(nombreServicio);
  const cms = firmarCms(tra, certPath, keyPath);

  let resp: Record<string, unknown>;
  try {
    resp = await llamarSoap({
      url: ENDPOINTS[entorno].wsaa,
      metodo: 'loginCms',
      namespace: NS.wsaa,
      soapAction: '',
      cuerpo: `<in0>${esc(cms)}</in0>`,
    });
  } catch (e) {
    if (e instanceof SoapError) {
      throw new Error(traducirErrorWsaa(e, entorno, nombreServicio));
    }
    throw e;
  }

  const ticket = parsearTA(String(resp['loginCmsReturn'] ?? ''));
  guardarTicket(entorno, nombreServicio, ticket);
  return ticket;
}

/** Los mensajes del WSAA son cripticos; estos son los que se ven en la practica. */
function traducirErrorWsaa(e: SoapError, entorno: Entorno, servicio: string): string {
  const m = e.message;
  if (/ya posee un TA valido/i.test(m)) {
    return (
      `El WSAA dice que ya existe un ticket vigente para "${servicio}".\n` +
      `Normalmente significa que el cache local se borro pero el anterior sigue vivo.\n` +
      `Esperá unos minutos y reintentá, o usá \`arca estado --forzar-ticket\` cuando venza.`
    );
  }
  if (/Computador no autorizado|no autorizado a acceder/i.test(m)) {
    return (
      `El certificado no esta autorizado a usar el servicio "${servicio}" en ${entorno}.\n` +
      `Falta asociar el servicio al alias del certificado:\n` +
      `  - produccion: ARCA con clave fiscal -> "Administrador de Relaciones de Clave Fiscal"\n` +
      `                -> Nueva Relacion -> Servicio "${servicio}" -> representante = el alias del certificado\n` +
      `  - homologacion: https://wsass-homo.afip.gob.ar/wsass/portal/main.aspx -> "Autorizar Servicio"\n` +
      `WSAA original: ${m}`
    );
  }
  if (/El certificado no es valido|certificado digital invalido|CMS no es valido/i.test(m)) {
    return (
      `El WSAA rechazo el CMS firmado. Causas habituales:\n` +
      `  - el certificado vencio (verificar: openssl x509 -noout -dates -in <cert>)\n` +
      `  - el certificado es de homologacion y estas apuntando a produccion (o al reves)\n` +
      `  - el reloj del sistema esta corrido (verificar: timedatectl)\n` +
      `WSAA original: ${m}`
    );
  }
  return `El WSAA rechazo el pedido de ticket para "${servicio}" en ${entorno}: ${m}`;
}

/** Bloque <Auth> comun a WSFEv1 y WSFEX. */
export function bloqueAuth(ticket: TicketAcceso, cuit: string): string {
  return (
    '<Auth>' +
    `<Token>${esc(ticket.token)}</Token>` +
    `<Sign>${esc(ticket.sign)}</Sign>` +
    `<Cuit>${esc(cuit)}</Cuit>` +
    '</Auth>'
  );
}
