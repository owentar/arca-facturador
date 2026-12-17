import { llamarSoap, SoapError, tag, comoArray, comoNumero, comoTexto } from './soap.ts';
import { COND_IVA_RECEPTOR, ENDPOINTS, NS } from './tables.ts';
import { obtenerTicket } from './wsaa.ts';
import type { Config, Entorno } from './types.ts';

// Padron - Constancia de Inscripcion (ws_sr_constancia_inscripcion).
//
// Antes se llamaba ws_sr_padron_a5. ARCA lo renombro y deprecó el nombre viejo,
// pero el endpoint sigue siendo personaServiceA5 y el namespace tambien.
// Manual: https://www.afip.gob.ar/ws/WSCI/manual_ws_sr_ws_constancia_inscripcion.pdf
//
// Devuelve la constancia de inscripcion de cualquier CUIT: razon social,
// domicilio fiscal, estado de la clave, impuestos en los que esta inscripto y
// categoria de monotributo. De ahi se deduce la condicion frente al IVA, que es
// justo el dato que la RG 5616 volvio obligatorio en cada comprobante.

export type Contexto = { config: Config; entorno: Entorno };

/** Codigos de impuesto de ARCA que definen la situacion frente al IVA. */
const IMPUESTO_IVA = 30;
const IMPUESTO_IVA_EXENTO = 32;
const IMPUESTO_MONOTRIBUTO = 20;

export type DatosPadron = {
  cuit: string;
  /** Razon social, o apellido y nombre armados */
  nombre: string;
  tipoPersona: string;
  /** ACTIVO, INACTIVO... */
  estadoClave: string;
  domicilio: string;
  localidad: string;
  provincia: string;
  codigoPostal: string;
  /** Texto para imprimir: "Responsable Inscripto", "Responsable Monotributo"... */
  condicionIva: string;
  /** Id de CondicionIVAReceptorId de WSFEv1 (RG 5616) */
  condicionIvaReceptorId: number;
  impuestos: { id: number; descripcion: string }[];
  /** `periodo` viene como aaaamm: cuando el contribuyente registro esa actividad */
  actividades: { id: number; descripcion: string; periodo?: number }[];
  /** true si el padron no trajo datos de regimen general ni de monotributo */
  sinDatosImpositivos: boolean;
};

/**
 * Deduce la condicion frente al IVA a partir de los impuestos inscriptos.
 *
 * El padron no devuelve "condicion frente al IVA" como tal: devuelve la lista
 * de impuestos, y la condicion se infiere de cuales estan presentes. El
 * monotributo se chequea primero porque un monotributista puede figurar con
 * otros impuestos, pero nunca es responsable inscripto en IVA.
 */
/**
 * La descripcion tal como la publica ARCA. Importa que salga textual: es la que
 * imprime Comprobantes en Linea ("IVA Responsable Inscripto", no "Responsable
 * Inscripto"), y la factura se compara contra esas.
 */
export function textoCondicionIva(receptorId: number): string {
  return COND_IVA_RECEPTOR.find((c) => c.id === receptorId)?.desc ?? 'Consumidor Final';
}

export function condicionIvaDesdeImpuestos(
  impuestos: { id: number }[],
  hayMonotributo: boolean,
): { texto: string; receptorId: number } {
  const tiene = (id: number) => impuestos.some((i) => i.id === id);

  const resultado = (receptorId: number) => ({ texto: textoCondicionIva(receptorId), receptorId });

  if (hayMonotributo || tiene(IMPUESTO_MONOTRIBUTO)) return resultado(6);
  if (tiene(IMPUESTO_IVA)) return resultado(1);
  if (tiene(IMPUESTO_IVA_EXENTO)) return resultado(4);
  // Sin IVA ni monotributo no se puede afirmar mas que esto; el usuario corrige
  // si corresponde otra cosa.
  return resultado(5);
}

export class PadronNoEncontrado extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'PadronNoEncontrado';
  }
}

/** Chequeo de salud. No requiere ticket. */
export async function dummy(ctx: Contexto): Promise<{ appServer: string; dbServer: string; authServer: string }> {
  const resp = await llamarSoap({
    url: ENDPOINTS[ctx.entorno].padron,
    metodo: 'dummy',
    namespace: NS.padron,
    prefijo: 'a5',
    soapAction: '',
    cuerpo: '',
  });
  const r = ((resp['return'] ?? {}) as Record<string, unknown>);
  return {
    appServer: comoTexto(r['appserver']),
    dbServer: comoTexto(r['dbserver']),
    authServer: comoTexto(r['authserver']),
  };
}

/** Consulta la constancia de inscripción de un CUIT. */
export async function consultar(ctx: Contexto, cuit: string): Promise<DatosPadron> {
  const limpio = cuit.replace(/\D/g, '');
  if (!/^\d{11}$/.test(limpio)) {
    throw new Error(`"${cuit}" no es un CUIT válido: tienen que ser 11 dígitos.`);
  }

  const ticket = await obtenerTicket(ctx.config, ctx.entorno, 'padron');
  let resp: Record<string, unknown>;
  try {
    resp = await pedirPersona(ctx, ticket.token, ticket.sign, limpio);
  } catch (e) {
    if (e instanceof SoapError) throw new Error(explicarFallo(e.message, limpio, ctx.entorno));
    throw e;
  }

  const ret = (resp['personaReturn'] ?? {}) as Record<string, unknown>;
  const errorConstancia = comoTexto((ret['errorConstancia'] as any)?.['error'] ?? ret['errorConstancia']);
  const generales = (ret['datosGenerales'] ?? {}) as Record<string, unknown>;

  // El padron informa algunos fallos como soap:Fault y otros dentro de
  // errorConstancia; los dos caminos terminan en el mismo mensaje.
  if (Object.keys(generales).length === 0) {
    throw new PadronNoEncontrado(explicarFallo(errorConstancia, limpio, ctx.entorno));
  }

  const regimen = (ret['datosRegimenGeneral'] ?? {}) as Record<string, unknown>;
  const monotributo = (ret['datosMonotributo'] ?? {}) as Record<string, unknown>;

  const impuestos = comoArray<Record<string, unknown>>(regimen['impuesto']).map((i) => ({
    id: comoNumero(i['idImpuesto']),
    descripcion: comoTexto(i['descripcionImpuesto']),
  }));
  const actividades = [
    ...comoArray<Record<string, unknown>>(regimen['actividad']),
    ...comoArray<Record<string, unknown>>(monotributo['actividad']),
  ].map((a) => ({
    id: comoNumero(a['idActividad']),
    descripcion: comoTexto(a['descripcionActividad']),
    periodo: comoNumero(a['periodo']) || undefined,
  }));

  const hayMonotributo = Object.keys(monotributo).length > 0;
  const cond = condicionIvaDesdeImpuestos(impuestos, hayMonotributo);

  const dom = (generales['domicilioFiscal'] ?? {}) as Record<string, unknown>;
  const razon = comoTexto(generales['razonSocial']);
  const apellido = comoTexto(generales['apellido']);
  const nombre = comoTexto(generales['nombre']);

  return {
    cuit: limpio,
    nombre: razon || [apellido, nombre].filter(Boolean).join(' ') || '(sin nombre)',
    tipoPersona: comoTexto(generales['tipoPersona']),
    estadoClave: comoTexto(generales['estadoClave']),
    domicilio: comoTexto(dom['direccion']),
    localidad: comoTexto(dom['localidad']),
    provincia: comoTexto(dom['descripcionProvincia']),
    codigoPostal: comoTexto(dom['codPostal']),
    condicionIva: cond.texto,
    condicionIvaReceptorId: cond.receptorId,
    impuestos,
    actividades,
    sinDatosImpositivos: impuestos.length === 0 && !hayMonotributo,
  };
}

async function pedirPersona(
  ctx: Contexto,
  token: string,
  sign: string,
  cuit: string,
): Promise<Record<string, unknown>> {
  return llamarSoap({
    url: ENDPOINTS[ctx.entorno].padron,
    metodo: 'getPersona_v2',
    namespace: NS.padron,
    // Los parametros van SIN namespace; ver la nota de `prefijo` en soap.ts.
    prefijo: 'a5',
    soapAction: '',
    cuerpo:
      tag('token', token) + tag('sign', sign) + tag('cuitRepresentada', ctx.config.cuit) + tag('idPersona', cuit),
  });
}

/**
 * Traduce los fallos del padron, que llegan como soap:Fault con textos que no
 * dicen nada por si solos y no estan documentados en el manual.
 */
function explicarFallo(mensaje: string, cuit: string, entorno: Entorno): string {
  const enHomo = entorno === 'homologacion';
  const notaHomo = enHomo
    ? '\n  En homologación el padrón no espeja el padrón real: tiene un set acotado de\n' +
      '  CUITs de prueba, varios con datos incompletos. Probá con 30202020204.'
    : '';

  if (/No existe persona con ese Id/i.test(mensaje)) {
    return `El CUIT ${cuit} no figura en el padrón de ${entorno}.${notaHomo}`;
  }
  if (/No es posible calcular el id AT/i.test(mensaje)) {
    return (
      `El padrón de ${entorno} tiene al CUIT ${cuit} pero no puede armar su constancia: ` +
      `le faltan datos internos.${notaHomo}`
    );
  }
  if (/Domicilio Incompleto/i.test(mensaje)) {
    return `El padrón tiene al CUIT ${cuit} con el domicilio incompleto y no devuelve la constancia.${notaHomo}`;
  }
  if (/Token (malformado|invalido)|expirado/i.test(mensaje)) {
    return `El ticket de acceso no sirve: ${mensaje}\n  Probá \`arca estado --forzar-ticket\`.`;
  }
  return `El padrón rechazó la consulta del CUIT ${cuit}: ${mensaje}${notaHomo}`;
}

/** Domicilio en una linea, como se imprime en el comprobante. */
export function domicilioCompleto(d: DatosPadron): string {
  return [d.domicilio, d.localidad, d.provincia, d.codigoPostal ? `CP ${d.codigoPostal}` : '']
    .filter((x) => x && x.trim())
    .join(', ');
}
