import { llamarSoap, tag, comoArray, comoNumero, comoTexto } from './soap.ts';
import { ENDPOINTS, NS } from './tables.ts';
import { bloqueAuth, obtenerTicket } from './wsaa.ts';
import { fmt } from './num.ts';
import type { Config, Entorno } from './types.ts';
import type { TotalesFe } from './calculo.ts';

// WSFEv1 - Facturas A, B y C.
// Manual del desarrollador RG 4291 "Proyecto FE" v4.7 (2026-09-01).
// Endpoint y campos: https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf

export type Contexto = { config: Config; entorno: Entorno };

async function invocar(
  ctx: Contexto,
  metodo: string,
  cuerpoExtra = '',
  opciones: { conAuth?: boolean } = {},
): Promise<Record<string, unknown>> {
  const conAuth = opciones.conAuth !== false;
  let auth = '';
  if (conAuth) {
    const ticket = await obtenerTicket(ctx.config, ctx.entorno, 'wsfev1');
    auth = bloqueAuth(ticket, ctx.config.cuit);
  }
  const resp = await llamarSoap({
    url: ENDPOINTS[ctx.entorno].wsfev1,
    metodo,
    namespace: NS.wsfev1,
    cuerpo: auth + cuerpoExtra,
  });
  return (resp[`${metodo}Result`] ?? resp) as Record<string, unknown>;
}

/** Chequeo de salud del servicio. No requiere ticket. */
export async function dummy(ctx: Contexto): Promise<{ appServer: string; dbServer: string; authServer: string }> {
  const r = await invocar(ctx, 'FEDummy', '', { conAuth: false });
  return {
    appServer: comoTexto(r['AppServer']),
    dbServer: comoTexto(r['DbServer']),
    authServer: comoTexto(r['AuthServer']),
  };
}

export type ErrorArca = { codigo: number; mensaje: string };

function extraerErrores(nodo: unknown): ErrorArca[] {
  const cont = nodo as Record<string, unknown> | undefined;
  return comoArray(cont?.['Err']).map((e: any) => ({
    codigo: comoNumero(e?.Code),
    mensaje: comoTexto(e?.Msg),
  }));
}

function extraerObservaciones(nodo: unknown): ErrorArca[] {
  const cont = nodo as Record<string, unknown> | undefined;
  return comoArray(cont?.['Obs']).map((o: any) => ({
    codigo: comoNumero(o?.Code),
    mensaje: comoTexto(o?.Msg),
  }));
}

export class ArcaRechazo extends Error {
  readonly errores: ErrorArca[];
  readonly observaciones: ErrorArca[];
  constructor(mensaje: string, errores: ErrorArca[], observaciones: ErrorArca[] = []) {
    super(mensaje);
    this.name = 'ArcaRechazo';
    this.errores = errores;
    this.observaciones = observaciones;
  }
}

function fallarSiHayErrores(r: Record<string, unknown>, contexto: string): void {
  const errores = extraerErrores(r['Errors']);
  if (errores.length > 0) {
    const detalle = errores.map((e) => `  [${e.codigo}] ${e.mensaje}`).join('\n');
    throw new ArcaRechazo(`${contexto}:\n${detalle}`, errores);
  }
}

/** Ultimo numero autorizado para un tipo de comprobante y punto de venta. */
export async function ultimoAutorizado(ctx: Contexto, ptoVta: number, cbteTipo: number): Promise<number> {
  const r = await invocar(ctx, 'FECompUltimoAutorizado', tag('PtoVta', ptoVta) + tag('CbteTipo', cbteTipo));
  fallarSiHayErrores(r, `No se pudo consultar el ultimo comprobante tipo ${cbteTipo} del punto de venta ${ptoVta}`);
  return comoNumero(r['CbteNro']);
}

/** Consulta un comprobante ya autorizado. */
export async function consultarComprobante(
  ctx: Contexto,
  ptoVta: number,
  cbteTipo: number,
  cbteNro: number,
): Promise<Record<string, unknown>> {
  const r = await invocar(
    ctx,
    'FECompConsultar',
    '<FeCompConsReq>' + tag('CbteTipo', cbteTipo) + tag('CbteNro', cbteNro) + tag('PtoVta', ptoVta) + '</FeCompConsReq>',
  );
  fallarSiHayErrores(r, `No se pudo consultar el comprobante ${cbteTipo}-${ptoVta}-${cbteNro}`);
  return (r['ResultGet'] ?? {}) as Record<string, unknown>;
}

/** Devuelve una tabla de parametros (FEParamGet*) como filas crudas. */
export async function tablaParametros(ctx: Contexto, metodo: string): Promise<Record<string, unknown>[]> {
  const r = await invocar(ctx, metodo);
  fallarSiHayErrores(r, `No se pudo leer la tabla ${metodo}`);
  // Cada metodo devuelve el array con su propio nombre de contenedor
  // (ResultGet.CbteTipo, ResultGet.IvaTipo, ...), asi que tomamos el primero.
  const resultGet = (r['ResultGet'] ?? {}) as Record<string, unknown>;
  const primera = Object.values(resultGet)[0];
  return comoArray<Record<string, unknown>>(primera);
}

/** Cotizacion oficial de una moneda segun ARCA. */
export async function cotizacion(ctx: Contexto, monId: string, fecha?: string): Promise<number> {
  const r = await invocar(ctx, 'FEParamGetCotizacion', tag('MonId', monId) + tag('FchCotiz', fecha));
  fallarSiHayErrores(r, `No se pudo obtener la cotizacion de ${monId}`);
  const rg = (r['ResultGet'] ?? {}) as Record<string, unknown>;
  return comoNumero(rg['MonCotiz']);
}

export type SolicitudFe = {
  cbteTipo: number;
  ptoVta: number;
  cbteNro: number;
  concepto: 1 | 2 | 3;
  docTipo: number;
  docNro: string;
  condicionIvaReceptorId: number;
  /** yyyymmdd */
  fecha: string;
  fchServDesde?: string;
  fchServHasta?: string;
  fchVtoPago?: string;
  monId: string;
  monCotiz: number;
  canMisMonExt?: 'S' | 'N';
  totales: TotalesFe;
};

/**
 * El orden de los tags no es decorativo: el .asmx valida contra un xsd:sequence
 * y un campo fuera de lugar produce un error generico y desorientador.
 */
export function armarDetalle(s: SolicitudFe): string {
  const t = s.totales;
  const esC = t.iva.length === 0;

  const ivaXml = esC
    ? ''
    : '<Iva>' +
      t.iva
        .map(
          (a) =>
            '<AlicIva>' + tag('Id', a.id) + tag('BaseImp', fmt(a.baseImp)) + tag('Importe', fmt(a.importe)) + '</AlicIva>',
        )
        .join('') +
      '</Iva>';

  const tributosXml =
    t.tributos.length === 0
      ? ''
      : '<Tributos>' +
        t.tributos
          .map((tr) => {
            const importe = (tr.baseImp * tr.alic) / 100;
            return (
              '<Tributo>' +
              tag('Id', tr.id) +
              tag('Desc', tr.desc) +
              tag('BaseImp', fmt(tr.baseImp)) +
              tag('Alic', fmt(tr.alic)) +
              tag('Importe', fmt(importe)) +
              '</Tributo>'
            );
          })
          .join('') +
        '</Tributos>';

  return (
    '<FECAEDetRequest>' +
    tag('Concepto', s.concepto) +
    tag('DocTipo', s.docTipo) +
    tag('DocNro', s.docNro) +
    tag('CbteDesde', s.cbteNro) +
    tag('CbteHasta', s.cbteNro) +
    tag('CbteFch', s.fecha) +
    tag('ImpTotal', fmt(t.impTotal)) +
    tag('ImpTotConc', fmt(t.impTotConc)) +
    tag('ImpNeto', fmt(t.impNeto)) +
    tag('ImpOpEx', fmt(t.impOpEx)) +
    tag('ImpTrib', fmt(t.impTrib)) +
    tag('ImpIVA', fmt(t.impIVA)) +
    // Obligatorios para concepto 2 (servicios) y 3 (productos y servicios).
    tag('FchServDesde', s.concepto === 1 ? undefined : s.fchServDesde) +
    tag('FchServHasta', s.concepto === 1 ? undefined : s.fchServHasta) +
    tag('FchVtoPago', s.concepto === 1 ? undefined : s.fchVtoPago) +
    tag('MonId', s.monId) +
    tag('MonCotiz', fmt(s.monCotiz, 6)) +
    tag('CanMisMonExt', s.canMisMonExt) +
    // Obligatorio por RG 5616 (validacion 10246 rechaza el comprobante sin este dato).
    tag('CondicionIVAReceptorId', s.condicionIvaReceptorId) +
    tributosXml +
    ivaXml +
    '</FECAEDetRequest>'
  );
}

export type ResultadoCae = {
  resultado: 'A' | 'P' | 'R';
  cae: string | null;
  caeVto: string | null;
  cbteNro: number;
  observaciones: ErrorArca[];
  requestXml: string;
  respuesta: Record<string, unknown>;
};

/** Solicita el CAE de un comprobante A, B o C. */
export async function solicitarCae(ctx: Contexto, s: SolicitudFe): Promise<ResultadoCae> {
  const cuerpo =
    '<FeCAEReq>' +
    '<FeCabReq>' +
    tag('CantReg', 1) +
    tag('PtoVta', s.ptoVta) +
    tag('CbteTipo', s.cbteTipo) +
    '</FeCabReq>' +
    '<FeDetReq>' +
    armarDetalle(s) +
    '</FeDetReq>' +
    '</FeCAEReq>';

  const r = await invocar(ctx, 'FECAESolicitar', cuerpo);

  // Errores de cabecera: el lote entero no se proceso.
  fallarSiHayErrores(r, 'ARCA rechazo la solicitud de CAE');

  const cabResp = (r['FeCabResp'] ?? {}) as Record<string, unknown>;
  const detResp = comoArray<Record<string, unknown>>(
    ((r['FeDetResp'] ?? {}) as Record<string, unknown>)['FECAEDetResponse'],
  )[0];

  if (!detResp) {
    throw new ArcaRechazo('ARCA no devolvio el detalle de la respuesta.', [], []);
  }

  const resultado = (comoTexto(detResp['Resultado']) || comoTexto(cabResp['Resultado'])) as 'A' | 'P' | 'R';
  const observaciones = extraerObservaciones(detResp['Observaciones']);
  const cae = comoTexto(detResp['CAE']) || null;

  if (resultado === 'R') {
    const detalle = observaciones.map((o) => `  [${o.codigo}] ${o.mensaje}`).join('\n');
    throw new ArcaRechazo(
      `ARCA rechazo el comprobante (Resultado=R):\n${detalle || '  sin observaciones informadas'}`,
      [],
      observaciones,
    );
  }

  return {
    resultado,
    cae,
    caeVto: comoTexto(detResp['CAEFchVto']) || null,
    cbteNro: comoNumero(detResp['CbteDesde']) || s.cbteNro,
    observaciones,
    requestXml: cuerpo.replace(/<Token>[^<]*<\/Token>/, '<Token>***</Token>'),
    respuesta: r,
  };
}
