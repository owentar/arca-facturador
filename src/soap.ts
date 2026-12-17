import { XMLParser } from 'fast-xml-parser';
import { ajustarCifradosTls } from './tls.ts';

// Cada llamada a ARCA pasa por aca, asi que es el punto donde conviene fijarlo.
ajustarCifradosTls();

// Los WS de ARCA son SOAP 1.1 clasicos. En lugar de arrastrar una libreria de
// SOAP completa, armamos el sobre a mano: las estructuras estan fijadas por los
// manuales y asi se controla exactamente el orden de los tags, que los .asmx de
// ARCA validan de forma estricta (xsd:sequence).

const parser = new XMLParser({
  ignoreAttributes: true,
  // Sin esto, un array de un solo elemento llega como objeto y un CAE de
  // "00000000000000" llegaria como numero perdiendo los ceros.
  parseTagValue: false,
  trimValues: true,
  removeNSPrefix: true,
});

export class SoapError extends Error {
  readonly faultCode: string | undefined;
  readonly cuerpo: string;
  constructor(mensaje: string, cuerpo: string, faultCode?: string) {
    super(mensaje);
    this.name = 'SoapError';
    this.cuerpo = cuerpo;
    this.faultCode = faultCode;
  }
}

/** Escapa los cinco caracteres que no pueden viajar crudos en un nodo XML. */
export function esc(valor: string | number): string {
  return String(valor)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Construye `<tag>valor</tag>`, u `''` si el valor es null/undefined/''. */
export function tag(nombre: string, valor: string | number | null | undefined): string {
  if (valor === null || valor === undefined || valor === '') return '';
  return `<${nombre}>${esc(valor)}</${nombre}>`;
}

export type LlamadaSoap = {
  url: string;
  /** Nombre del metodo, ej. "FECAESolicitar" */
  metodo: string;
  /** Namespace del servicio, ej. "http://ar.gov.afip.dif.FEV1/" */
  namespace: string;
  /** Contenido interno del elemento del metodo (ya serializado) */
  cuerpo: string;
  /**
   * El WSAA usa un namespace para el elemento y otro para el SOAPAction.
   * Si se omite, el SOAPAction es `${namespace}${metodo}`.
   */
  soapAction?: string;
  /**
   * Prefijo para el elemento del metodo, p. ej. "a5" -> `<a5:getPersona_v2>`.
   *
   * Cambia en que namespace quedan los hijos, y no es cosmetico. Sin prefijo se
   * declara `xmlns=` por defecto y los hijos lo heredan, que es lo que esperan
   * WSFEv1 y WSFEX (elementFormDefault="qualified"). Con prefijo, el namespace
   * queda solo en el metodo y los hijos van sin namespace, que es lo que espera
   * el padron (elementFormDefault="unqualified", el default de JAX-WS).
   */
  prefijo?: string;
  timeoutMs?: number;
};

export async function llamarSoap(ll: LlamadaSoap): Promise<Record<string, unknown>> {
  const soapAction = ll.soapAction ?? `${ll.namespace}${ll.metodo}`;
  const sobre =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"' +
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
    ' xmlns:xsd="http://www.w3.org/2001/XMLSchema">' +
    '<soap:Body>' +
    (ll.prefijo
      ? `<${ll.prefijo}:${ll.metodo} xmlns:${ll.prefijo}="${ll.namespace}">${ll.cuerpo}` +
        `</${ll.prefijo}:${ll.metodo}>`
      : `<${ll.metodo} xmlns="${ll.namespace}">${ll.cuerpo}</${ll.metodo}>`) +
    '</soap:Body></soap:Envelope>';

  const controlador = new AbortController();
  const timeout = setTimeout(() => controlador.abort(), ll.timeoutMs ?? 60_000);

  let respuesta: Response;
  let texto: string;
  try {
    respuesta = await fetch(ll.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: `"${soapAction}"`,
      },
      body: sobre,
      signal: controlador.signal,
    });
    texto = await respuesta.text();
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new SoapError(`Timeout llamando a ${ll.metodo} en ${ll.url}`, '');
    }
    // `fetch failed` por si solo no dice nada: el motivo real (ENOTFOUND,
    // ECONNREFUSED, certificado invalido) viene en error.cause.
    const causa = e instanceof Error ? (e.cause as { code?: string; message?: string } | undefined) : undefined;
    const motivo = causa?.code
      ? `${causa.code}${causa.message ? ` (${causa.message})` : ''}`
      : (causa?.message ?? (e instanceof Error ? e.message : String(e)));
    const pista =
      causa?.code === 'ENOTFOUND'
        ? '\n  El host no resuelve. Verificá la conexión; si persiste, puede ser que ARCA haya movido el endpoint.'
        : causa?.code === 'ECONNREFUSED' || causa?.code === 'ETIMEDOUT'
          ? '\n  El host resuelve pero no responde: puede estar caído o bloqueado por un firewall.'
          : '';
    throw new SoapError(`No pude conectarme a ${ll.url}: ${motivo}${pista}`, '');
  } finally {
    clearTimeout(timeout);
  }

  const parseado = parser.parse(texto) as Record<string, any>;
  const sobreResp = parseado['Envelope'] ?? {};
  const cuerpoResp = sobreResp['Body'] ?? {};

  // Un soap:Fault llega con HTTP 500. Lo traducimos antes de mirar el resultado.
  const fault = cuerpoResp['Fault'];
  if (fault) {
    const mensaje = String(fault['faultstring'] ?? 'Fault SOAP sin descripcion');
    throw new SoapError(mensaje, texto, fault['faultcode'] ? String(fault['faultcode']) : undefined);
  }

  if (!respuesta.ok) {
    throw new SoapError(`HTTP ${respuesta.status} desde ${ll.url}`, texto);
  }

  // Un elemento vacio (`<mResponse/>`) se parsea como cadena vacia, que es
  // falsy pero valido: hay que distinguir ausente de vacio.
  const clave = `${ll.metodo}Response`;
  if (!(clave in cuerpoResp)) {
    throw new SoapError(`Respuesta inesperada para ${ll.metodo}`, texto);
  }
  const resp = cuerpoResp[clave];
  return (typeof resp === 'object' && resp !== null ? resp : {}) as Record<string, unknown>;
}

/**
 * fast-xml-parser colapsa los arrays de un solo elemento a objeto. Los arrays
 * de ARCA (Obs, Err, items, tablas de parametros) hay que normalizarlos siempre.
 */
export function comoArray<T = any>(valor: unknown): T[] {
  if (valor === null || valor === undefined || valor === '') return [];
  return Array.isArray(valor) ? (valor as T[]) : [valor as T];
}

export function comoNumero(valor: unknown): number {
  if (valor === null || valor === undefined || valor === '') return 0;
  const n = Number(valor);
  return Number.isFinite(n) ? n : 0;
}

export function comoTexto(valor: unknown): string {
  if (valor === null || valor === undefined) return '';
  return String(valor);
}
