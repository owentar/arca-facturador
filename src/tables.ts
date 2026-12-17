// Tablas de codigos de ARCA.
//
// Todo lo que el WS expone por un metodo FEParamGet*/FEXGetPARAM_* se consulta
// en linea (ver `arca params`) porque cambia sin aviso. Lo que esta aca es solo
// lo que necesitamos antes de tener un ticket de acceso, o lo que el manual fija
// de forma literal y no tiene metodo de consulta.

export const ENDPOINTS = {
  homologacion: {
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms',
    wsfev1: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx',
    wsfex: 'https://wswhomo.afip.gov.ar/wsfexv1/service.asmx',
    // El manual nombra awshomo.arca.gob.ar, pero ese host todavia no esta en
    // DNS: ARCA esta migrando afip.gov.ar -> arca.gob.ar y el de homologacion
    // aun no se publico. Se usa el dominio viejo, que resuelve y responde.
    padron: 'https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5',
  },
  produccion: {
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms',
    wsfev1: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx',
    wsfex: 'https://servicios1.afip.gov.ar/wsfexv1/service.asmx',
    padron: 'https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5',
  },
} as const;

export const NS = {
  wsfev1: 'http://ar.gov.afip.dif.FEV1/',
  wsfex: 'http://ar.gov.afip.dif.fexv1/',
  wsaa: 'http://wsaa.view.sua.dvadac.desein.afip.gov',
  padron: 'http://a5.soap.ws.server.puc.sr/',
} as const;

/** Tipos de comprobante que emite esta herramienta. */
export const TIPOS_CBTE = {
  A: { codigo: 1, nombre: 'Factura A', servicio: 'wsfev1' },
  B: { codigo: 6, nombre: 'Factura B', servicio: 'wsfev1' },
  C: { codigo: 11, nombre: 'Factura C', servicio: 'wsfev1' },
  E: { codigo: 19, nombre: 'Factura E (Exportacion)', servicio: 'wsfex' },
  NDE: { codigo: 20, nombre: 'Nota de Debito por operaciones con el Exterior', servicio: 'wsfex' },
  NCE: { codigo: 21, nombre: 'Nota de Credito por operaciones con el Exterior', servicio: 'wsfex' },
} as const;

export type ClaveTipoCbte = keyof typeof TIPOS_CBTE;

export function tipoCbtePorCodigo(codigo: number): { clave: ClaveTipoCbte; nombre: string } | null {
  for (const [clave, def] of Object.entries(TIPOS_CBTE)) {
    if (def.codigo === codigo) return { clave: clave as ClaveTipoCbte, nombre: def.nombre };
  }
  return null;
}

/** Alicuotas de IVA de WSFEv1. Fuente de verdad: FEParamGetTiposIva. */
export const ALICUOTAS_IVA = [
  { id: 3, desc: '0%', alicuota: 0 },
  { id: 4, desc: '10.5%', alicuota: 10.5 },
  { id: 5, desc: '21%', alicuota: 21 },
  { id: 6, desc: '27%', alicuota: 27 },
  { id: 8, desc: '5%', alicuota: 5 },
  { id: 9, desc: '2.5%', alicuota: 2.5 },
] as const;

export function alicuotaPorId(id: number): number {
  const found = ALICUOTAS_IVA.find((a) => a.id === id);
  if (!found) throw new Error(`Id de alicuota de IVA desconocido: ${id}. Ver \`arca params iva\`.`);
  return found.alicuota;
}

/** Tipos de documento mas usados. Fuente de verdad: FEParamGetTiposDoc. */
export const TIPOS_DOC = [
  { id: 80, desc: 'CUIT' },
  { id: 86, desc: 'CUIL' },
  { id: 96, desc: 'DNI' },
  { id: 99, desc: 'Consumidor final / sin identificar' },
] as const;

/**
 * Condicion frente al IVA del receptor (RG 5616, obligatoria).
 * Fuente de verdad: FEParamGetCondicionIvaReceptor. Esta lista es solo el
 * fallback para poder armar el prompt antes de tener ticket.
 */
export const COND_IVA_RECEPTOR = [
  { id: 1, desc: 'IVA Responsable Inscripto' },
  { id: 4, desc: 'IVA Sujeto Exento' },
  { id: 5, desc: 'Consumidor Final' },
  { id: 6, desc: 'Responsable Monotributo' },
  { id: 7, desc: 'Sujeto No Categorizado' },
  { id: 8, desc: 'Proveedor del Exterior' },
  { id: 9, desc: 'Cliente del Exterior' },
  { id: 10, desc: 'IVA Liberado - Ley 19.640' },
  { id: 13, desc: 'Monotributista Social' },
  { id: 15, desc: 'IVA No Alcanzado' },
  { id: 16, desc: 'Monotributo Trabajador Independiente Promovido' },
] as const;

/** Conceptos de WSFEv1. */
export const CONCEPTOS = [
  { id: 1, desc: 'Productos' },
  { id: 2, desc: 'Servicios' },
  { id: 3, desc: 'Productos y Servicios' },
] as const;

/** Tipos de exportacion de WSFEX. Fuente de verdad: FEXGetPARAM_Tipo_Expo. */
export const TIPOS_EXPO = [
  { id: 1, desc: 'Exportacion definitiva de bienes' },
  { id: 2, desc: 'Servicios' },
  { id: 4, desc: 'Otros' },
] as const;

/** Idiomas del comprobante E. Fuente de verdad: FEXGetPARAM_Idiomas. */
export const IDIOMAS = [
  { id: 1, desc: 'Espanol' },
  { id: 2, desc: 'Ingles' },
  { id: 3, desc: 'Portugues' },
] as const;

/**
 * Catalogo de tablas consultables, con el metodo de cada WS.
 * `arca params <clave>` las imprime.
 */
export const TABLAS_PARAM: Record<
  string,
  { servicio: 'wsfev1' | 'wsfex'; metodo: string; descripcion: string }
> = {
  'tipos-cbte': { servicio: 'wsfev1', metodo: 'FEParamGetTiposCbte', descripcion: 'Tipos de comprobante (WSFEv1)' },
  'tipos-doc': { servicio: 'wsfev1', metodo: 'FEParamGetTiposDoc', descripcion: 'Tipos de documento del receptor' },
  'tipos-concepto': { servicio: 'wsfev1', metodo: 'FEParamGetTiposConcepto', descripcion: 'Conceptos' },
  iva: { servicio: 'wsfev1', metodo: 'FEParamGetTiposIva', descripcion: 'Alicuotas de IVA' },
  tributos: { servicio: 'wsfev1', metodo: 'FEParamGetTiposTributos', descripcion: 'Tributos (IIBB, percepciones, etc)' },
  monedas: { servicio: 'wsfev1', metodo: 'FEParamGetTiposMonedas', descripcion: 'Monedas (WSFEv1)' },
  opcionales: { servicio: 'wsfev1', metodo: 'FEParamGetTiposOpcional', descripcion: 'Datos opcionales (WSFEv1)' },
  'ptos-venta': { servicio: 'wsfev1', metodo: 'FEParamGetPtosVenta', descripcion: 'Puntos de venta habilitados (WSFEv1)' },
  'cond-iva-receptor': {
    servicio: 'wsfev1',
    metodo: 'FEParamGetCondicionIvaReceptor',
    descripcion: 'Condicion frente al IVA del receptor (RG 5616)',
  },
  actividades: { servicio: 'wsfev1', metodo: 'FEParamGetActividades', descripcion: 'Actividades del emisor' },
  'tipo-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_Tipo_Expo', descripcion: 'Tipos de exportacion (WSFEX)' },
  idiomas: { servicio: 'wsfex', metodo: 'FEXGetPARAM_Idiomas', descripcion: 'Idiomas del comprobante E' },
  paises: { servicio: 'wsfex', metodo: 'FEXGetPARAM_DST_pais', descripcion: 'Paises de destino' },
  'cuit-paises': { servicio: 'wsfex', metodo: 'FEXGetPARAM_DST_CUIT', descripcion: 'CUIT por pais/contribuyente del exterior' },
  'monedas-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_MON', descripcion: 'Monedas habilitadas (WSFEX)' },
  'monedas-con-ctz': {
    servicio: 'wsfex',
    metodo: 'FEXGetPARAM_MON_CON_COTIZACION',
    descripcion: 'Monedas con cotizacion al cierre del dia habil anterior (exigido para Tipo_expo=2)',
  },
  incoterms: { servicio: 'wsfex', metodo: 'FEXGetPARAM_Incoterms', descripcion: 'Incoterms / clausula de venta' },
  umed: { servicio: 'wsfex', metodo: 'FEXGetPARAM_UMed', descripcion: 'Unidades de medida' },
  'tipos-cbte-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_Cbte_Tipo', descripcion: 'Tipos de comprobante (WSFEX)' },
  'ptos-venta-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_PtoVenta', descripcion: 'Puntos de venta habilitados (WSFEX)' },
  'opcionales-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_Opcionales', descripcion: 'Datos opcionales (WSFEX)' },
  'actividades-expo': { servicio: 'wsfex', metodo: 'FEXGetPARAM_Actividades', descripcion: 'Actividades del emisor (WSFEX)' },
};

/**
 * Codigo ISO 4217 de las monedas de ARCA, para mostrarlo como hace
 * "Comprobantes en Linea" ("USD - Dolar Estadounidense"). El WS devuelve su
 * propio codigo y la descripcion, pero no el ISO, asi que el mapeo va aca.
 * Lo que no este cae al codigo de ARCA, que siempre es correcto aunque sea
 * menos reconocible afuera.
 */
export const MONEDA_ISO: Record<string, string> = {
  PES: 'ARS',
  DOL: 'USD',
  '060': 'EUR',
  '012': 'CLP',
  '019': 'COP',
  '021': 'MXN',
  '033': 'UYU',
  '051': 'BOB',
  '053': 'PYG',
  '055': 'PEN',
  '056': 'BRL',
  '009': 'CHF',
  '010': 'GBP',
  '018': 'CAD',
  '023': 'AUD',
  '031': 'JPY',
  '025': 'CNY',
};

export function monedaMostrada(codigo: string, descripcion?: string): string {
  const iso = MONEDA_ISO[codigo] ?? codigo;
  return descripcion ? `${iso} - ${descripcion}` : iso;
}

/** Marca con la que Comprobantes en Linea asienta el cobro en divisa. */
export const MARCA_DIVISA = ' - Moneda Extranjera';

/**
 * Sugiere la forma de pago a partir de la recordada, agregando o quitando la
 * marca de cobro en divisa segun corresponda. El campo es texto libre (C50) y
 * es el unico lugar del comprobante impreso donde se ve que la operacion se
 * cancela en moneda extranjera, pero el valor base lo elige el usuario: por eso
 * se compone sobre lo recordado en vez de reemplazarlo.
 */
export function formaPagoSugerida(base: string, enDivisa: boolean): string {
  const limpia = base.replace(/\s*-\s*moneda\s+extranjera\s*$/i, '').trim();
  if (!enDivisa) return limpia;
  const conMarca = limpia + MARCA_DIVISA;
  // Si no entra en los 50 caracteres se deja la base: el limite lo impone ARCA.
  return conMarca.length <= 50 ? conMarca : limpia;
}

/**
 * Los dos servicios devuelven los puntos de venta con columnas distintas:
 * WSFEv1 usa Nro/Bloqueado/FchBaja y WSFEX, Pve_Nro/Pve_Bloqueado/Pve_FchBaja.
 * Estas dos funciones leen cualquiera de las dos formas.
 */
export function puntoDeVentaDeBaja(fila: Record<string, unknown>): boolean {
  const bloqueado = String(fila['Bloqueado'] ?? fila['Pve_Bloqueado'] ?? fila['Bloqueado_Ds'] ?? 'N')
    .trim()
    .toUpperCase();
  if (bloqueado === 'S' || bloqueado === 'SI') return true;
  const baja = String(fila['FchBaja'] ?? fila['Pve_FchBaja'] ?? '').trim().toUpperCase();
  return baja !== '' && baja !== 'NULL' && baja !== '0';
}

export function numerosDePuntoVenta(filas: Record<string, unknown>[]): number[] {
  return filas
    .map((f) => Number(f['Nro'] ?? f['Pve_Nro'] ?? f['Pto_venta'] ?? f['NroPtoVta']))
    .filter((n) => Number.isFinite(n) && n > 0);
}
