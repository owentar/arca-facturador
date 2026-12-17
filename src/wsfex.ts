import { llamarSoap, tag, comoArray, comoNumero, comoTexto, esc } from './soap.ts';
import { ENDPOINTS, NS } from './tables.ts';
import { bloqueAuth, obtenerTicket } from './wsaa.ts';
import { fmt } from './num.ts';
import { leerUltimoIdLocal, guardarUltimoIdLocal } from './store.ts';
import type { Config, Entorno } from './types.ts';
import type { ItemCalculado } from './calculo.ts';

// WSFEXv1 - Facturas E (exportacion), notas de debito y credito del exterior.
// Manual del desarrollador WSFEX v3.1.1 (2025-08-18).
// https://arca.gob.ar/ws/documentacion/manuales/WSFEX-Manualparaeldesarrollador_V3.1.1_ARCA.pdf

export type Contexto = { config: Config; entorno: Entorno };

export class FexRechazo extends Error {
  readonly codigo: number;
  constructor(codigo: number, mensaje: string) {
    super(`[${codigo}] ${mensaje}`);
    this.name = 'FexRechazo';
    this.codigo = codigo;
  }
}

async function invocar(
  ctx: Contexto,
  metodo: string,
  opciones: { authExtra?: string; cuerpoExtra?: string; conAuth?: boolean } = {},
): Promise<Record<string, unknown>> {
  let auth = '';
  if (opciones.conAuth !== false) {
    const ticket = await obtenerTicket(ctx.config, ctx.entorno, 'wsfex');
    // Varios metodos de WSFEX meten sus parametros DENTRO del bloque <Auth>
    // (FEXGetLast_CMP es el caso notorio), a diferencia de WSFEv1.
    const base = bloqueAuth(ticket, ctx.config.cuit);
    auth = opciones.authExtra ? base.replace('</Auth>', `${opciones.authExtra}</Auth>`) : base;
  }
  const resp = await llamarSoap({
    url: ENDPOINTS[ctx.entorno].wsfex,
    metodo,
    namespace: NS.wsfex,
    cuerpo: auth + (opciones.cuerpoExtra ?? ''),
  });
  const resultado = (resp[`${metodo}Result`] ?? resp) as Record<string, unknown>;
  // WSFEX informa el error en FEXErr con ErrCode 0 = OK.
  const err = resultado['FEXErr'] as Record<string, unknown> | undefined;
  const codigo = comoNumero(err?.['ErrCode']);
  if (codigo !== 0) {
    throw new FexRechazo(codigo, comoTexto(err?.['ErrMsg']) || `${metodo} fallo sin mensaje`);
  }
  return resultado;
}

export async function dummy(ctx: Contexto): Promise<{ appServer: string; dbServer: string; authServer: string }> {
  const resp = await llamarSoap({
    url: ENDPOINTS[ctx.entorno].wsfex,
    metodo: 'FEXDummy',
    namespace: NS.wsfex,
    cuerpo: '',
  });
  const r = (resp['FEXDummyResult'] ?? {}) as Record<string, unknown>;
  return {
    appServer: comoTexto(r['AppServer']),
    dbServer: comoTexto(r['DbServer']),
    authServer: comoTexto(r['AuthServer']),
  };
}

/** Ultimo comprobante autorizado para un punto de venta y tipo. */
export async function ultimoComprobante(
  ctx: Contexto,
  ptoVta: number,
  cbteTipo: number,
): Promise<{ nro: number; fecha: string }> {
  const r = await invocar(ctx, 'FEXGetLast_CMP', {
    authExtra: tag('Pto_venta', ptoVta) + tag('Cbte_Tipo', cbteTipo),
  });
  const res = (r['FEXResult_LastCMP'] ?? {}) as Record<string, unknown>;
  return { nro: comoNumero(res['Cbte_nro']), fecha: comoTexto(res['Cbte_fecha']) };
}

/** Consulta un comprobante E ya autorizado. */
export async function consultarComprobante(
  ctx: Contexto,
  ptoVta: number,
  cbteTipo: number,
  cbteNro: number,
): Promise<Record<string, unknown>> {
  const r = await invocar(ctx, 'FEXGetCMP', {
    cuerpoExtra:
      '<Cmp>' + tag('Cbte_Tipo', cbteTipo) + tag('Punto_vta', ptoVta) + tag('Cbte_nro', cbteNro) + '</Cmp>',
  });
  return (r['FEXResultGet'] ?? {}) as Record<string, unknown>;
}

/**
 * Ultimo Id de requerimiento usado por este CUIT.
 *
 * FEXAuthorize exige un Cmp.Id unico y creciente. Si se corta la conexion
 * despues de mandar el request, reenviar el MISMO Id es lo que permite
 * recuperar el CAE ya otorgado en lugar de duplicar el comprobante
 * (el WS responde con Reproceso="S"). Por eso el Id no se improvisa.
 */
export async function ultimoId(ctx: Contexto): Promise<number> {
  const r = await invocar(ctx, 'FEXGetLast_ID');
  const res = (r['FEXResultGet'] ?? {}) as Record<string, unknown>;
  const remoto = comoNumero(res['Id']);
  const local = leerUltimoIdLocal(ctx.entorno);
  // Si el local quedo adelantado (request enviado cuya respuesta no llego),
  // se respeta el mayor para no reusar un Id que el WS ya pudo haber visto.
  return Math.max(remoto, local);
}

export async function tablaParametros(ctx: Contexto, metodo: string): Promise<Record<string, unknown>[]> {
  const r = await invocar(ctx, metodo);
  const res = r['FEXResultGet'];
  if (res === undefined) return [];
  // Las tablas vienen como FEXResultGet > ClsFEXResponse_Xxx (array).
  const contenedor = res as Record<string, unknown>;
  const primera = Object.values(contenedor)[0];
  return comoArray<Record<string, unknown>>(primera ?? contenedor);
}

/** Cotizacion aduanera de una moneda. Valor orientativo segun el manual. */
export async function cotizacion(ctx: Contexto, monId: string, fecha?: string): Promise<number> {
  const r = await invocar(ctx, 'FEXGetPARAM_Ctz', {
    cuerpoExtra: tag('Mon_id', monId) + tag('FchCotiz', fecha),
  });
  const res = (r['FEXResultGet'] ?? {}) as Record<string, unknown>;
  return comoNumero(res['Mon_ctz']);
}

/** Verifica que un permiso de embarque exista y corresponda al destino. */
export async function verificarPermiso(
  ctx: Contexto,
  idPermiso: string,
  dstMerc: number,
): Promise<boolean> {
  const r = await invocar(ctx, 'FEXCheck_Permiso', {
    cuerpoExtra: tag('ID_Permiso', idPermiso) + tag('Dst_merc', dstMerc),
  });
  const res = (r['FEXResultGet'] ?? {}) as Record<string, unknown>;
  return comoTexto(res['Status']).toUpperCase() === 'OK';
}

export type Permiso = { idPermiso: string; dstMerc: number };

export type SolicitudFex = {
  /** Id de requerimiento. Lo asigna `siguienteId`, no el usuario. */
  id: number;
  /** yyyymmdd */
  fecha: string;
  /** 19 Factura E, 20 ND del exterior, 21 NC del exterior */
  cbteTipo: number;
  ptoVta: number;
  cbteNro: number;
  /** 1 bienes, 2 servicios, 4 otros */
  tipoExpo: 1 | 2 | 4;
  /** 'S' si ya hay despacho, 'N' si no, '' para tipoExpo 2/4 o NC/ND */
  permisoExistente: 'S' | 'N' | '';
  permisos: Permiso[];
  /** Pais de destino del comprobante */
  dstCmp: number;
  cliente: string;
  cuitPaisCliente?: string;
  domicilioCliente: string;
  idImpositivo?: string;
  monedaId: string;
  monedaCtz: number;
  canMisMonExt?: 'S' | 'N';
  obsComerciales?: string;
  impTotal: number;
  obs?: string;
  formaPago?: string;
  incoterms?: string;
  incotermsDs?: string;
  idiomaCbte: 1 | 2 | 3;
  items: ItemCalculado[];
  /** yyyymmdd. Obligatoria para factura E de servicios u otros (1672). */
  fechaPago?: string;
  cmpsAsoc?: { cbteTipo: number; ptoVta: number; nro: number; cuit?: string }[];
  opcionales?: { id: string; valor: string }[];
  actividades?: number[];
};

/** Valida contra las reglas del manual lo que se puede chequear sin llamar al WS. */
export function validarSolicitudFex(s: SolicitudFex): string[] {
  const problemas: string[] = [];
  const esFactura = s.cbteTipo === 19;

  if (!s.cuitPaisCliente && !s.idImpositivo) {
    problemas.push('Hay que informar Cuit_pais_cliente o Id_impositivo (al menos uno) — validacion 1580.');
  }
  if (!s.cliente.trim()) problemas.push('El nombre del cliente es obligatorio (1650).');
  if (s.cliente.length > 200) problemas.push('El nombre del cliente supera los 200 caracteres (1651).');
  if (!s.domicilioCliente.trim()) problemas.push('El domicilio del cliente es obligatorio (1660).');
  if (s.domicilioCliente.length > 300) problemas.push('El domicilio supera los 300 caracteres (1661).');

  if (esFactura && !s.formaPago?.trim()) {
    problemas.push('Forma_pago es obligatoria en factura E (1620).');
  }
  if (esFactura && s.tipoExpo === 1 && !s.incoterms) {
    problemas.push('Incoterms es obligatorio en factura E de bienes (1640).');
  }
  if (s.incotermsDs && s.incotermsDs.length > 20) {
    problemas.push('Incoterms_Ds supera los 20 caracteres (1642).');
  }

  // Tabla de permisos de embarque del manual (error 1720).
  if (s.tipoExpo === 1 && esFactura) {
    if (s.permisoExistente !== 'S' && s.permisoExistente !== 'N') {
      problemas.push('Con tipo de exportacion 1 y factura E, Permiso_existente debe ser "S" o "N" (1550).');
    }
    if (s.permisoExistente === 'S' && s.permisos.length === 0) {
      problemas.push('Permiso_existente="S" exige informar al menos un permiso de embarque (1720).');
    }
    if (s.permisoExistente === 'N' && s.permisos.length > 0) {
      problemas.push('Con Permiso_existente="N" no se deben enviar permisos (1720).');
    }
  } else {
    if (s.permisoExistente !== '') {
      problemas.push(
        `Permiso_existente debe ir vacio para tipo de exportacion ${s.tipoExpo} / comprobante ${s.cbteTipo} (1550).`,
      );
    }
    if (s.tipoExpo !== 1 && s.permisos.length > 0) {
      problemas.push('No se pueden informar permisos con tipo de exportacion 2 o 4 (1736).');
    }
  }

  if (esFactura && (s.tipoExpo === 2 || s.tipoExpo === 4) && !s.fechaPago) {
    problemas.push('Fecha_pago es obligatoria en factura E de servicios u otros (1672).');
  }
  if (!esFactura && s.fechaPago) {
    problemas.push('Fecha_pago solo se informa en factura E, no en notas de debito/credito (1673).');
  }
  if (esFactura && s.fechaPago && s.fechaPago < s.fecha) {
    problemas.push('Fecha_pago no puede ser anterior a la fecha del comprobante (1674).');
  }

  if ((s.cbteTipo === 20 || s.cbteTipo === 21) && (s.cmpsAsoc ?? []).length === 0 && s.tipoExpo === 2) {
    problemas.push('Las ND/NC de servicios exigen comprobante asociado (2047).');
  }

  if (s.items.length === 0 || s.items.length > 9999) {
    problemas.push('El comprobante debe tener entre 1 y 9999 items (1666).');
  }
  for (const [i, it] of s.items.entries()) {
    if (!it.descripcion.trim()) problemas.push(`Item ${i + 1}: la descripcion es obligatoria (1770).`);
    if (it.descripcion.length > 4000) problemas.push(`Item ${i + 1}: la descripcion supera 4000 caracteres (1770).`);
    if ((it.codigo ?? '').length > 50) problemas.push(`Item ${i + 1}: el codigo supera 50 caracteres (1760).`);
  }

  if (s.monedaId === 'PES' && s.monedaCtz !== 1) {
    problemas.push('Con Moneda_Id=PES la cotizacion debe ser 1 (1601).');
  }
  // La cotizacion solo se puede omitir cuando el comprobante se cancela en la
  // misma moneda extranjera: ahi la operacion no se liquida a pesos.
  if (s.monedaId !== 'PES' && !(s.monedaCtz > 0) && s.canMisMonExt !== 'S') {
    problemas.push(
      'Moneda_ctz es obligatoria y mayor a cero si no se informa CanMisMonExt="S" (1602).',
    );
  }
  if (s.monedaId === 'PES' && s.canMisMonExt) {
    problemas.push('Con Moneda_Id=PES no se debe informar CanMisMonExt (1605).');
  }
  if ((s.cbteTipo === 20 || s.cbteTipo === 21) && s.canMisMonExt) {
    problemas.push('En ND/NC del exterior no se debe informar CanMisMonExt (1605).');
  }

  if (s.ptoVta < 1 || s.ptoVta > 99998) problemas.push('El punto de venta debe estar entre 1 y 99998 (1510).');
  if (s.cbteNro < 1 || s.cbteNro > 99999999) problemas.push('El numero de comprobante debe estar entre 1 y 99999999 (1520).');

  return problemas;
}

/** Arma el bloque <Cmp>. El orden sigue el xsd del manual. */
export function armarCmp(s: SolicitudFex): string {
  const permisosXml =
    s.permisos.length === 0
      ? ''
      : '<Permisos>' +
        s.permisos
          .map((p) => '<Permiso>' + tag('Id_permiso', p.idPermiso) + tag('Dst_merc', p.dstMerc) + '</Permiso>')
          .join('') +
        '</Permisos>';

  const cmpsAsocXml =
    (s.cmpsAsoc ?? []).length === 0
      ? ''
      : '<Cmps_asoc>' +
        (s.cmpsAsoc ?? [])
          .map(
            (c) =>
              '<Cmp_asoc>' +
              tag('Cbte_tipo', c.cbteTipo) +
              tag('Cbte_punto_vta', c.ptoVta) +
              tag('Cbte_nro', c.nro) +
              tag('Cbte_cuit', c.cuit) +
              '</Cmp_asoc>',
          )
          .join('') +
        '</Cmps_asoc>';

  const itemsXml =
    '<Items>' +
    s.items
      .map((it) => {
        const umed = it.umed ?? 7;
        const esLeyenda = umed === 0 || umed === 97 || umed === 99;
        return (
          '<Item>' +
          tag('Pro_codigo', it.codigo) +
          tag('Pro_ds', it.descripcion) +
          // Con unidad 0/97/99 la cantidad y el precio deben ir en cero o ausentes (1775).
          (esLeyenda ? '' : tag('Pro_qty', fmt(it.cantidad, 6))) +
          tag('Pro_umed', umed) +
          (esLeyenda ? '' : tag('Pro_precio_uni', fmt(it.precioUnitario, 6))) +
          (esLeyenda || it.bonificacion === 0 ? '' : tag('Pro_bonificacion', fmt(it.bonificacion, 6))) +
          tag('Pro_total_item', fmt(it.totalItem)) +
          '</Item>'
        );
      })
      .join('') +
    '</Items>';

  const opcionalesXml =
    (s.opcionales ?? []).length === 0
      ? ''
      : '<Opcionales>' +
        (s.opcionales ?? [])
          .map((o) => '<Opcional>' + tag('Id', o.id) + tag('Valor', o.valor) + '</Opcional>')
          .join('') +
        '</Opcionales>';

  const actividadesXml =
    (s.actividades ?? []).length === 0
      ? ''
      : '<Actividades>' +
        (s.actividades ?? []).map((id) => '<Actividad>' + tag('Id', id) + '</Actividad>').join('') +
        '</Actividades>';

  return (
    '<Cmp>' +
    tag('Id', s.id) +
    tag('Fecha_cbte', s.fecha) +
    tag('Cbte_Tipo', s.cbteTipo) +
    tag('Punto_vta', s.ptoVta) +
    tag('Cbte_nro', s.cbteNro) +
    tag('Tipo_expo', s.tipoExpo) +
    // El campo es obligatorio pero admite valor vacio; hay que mandar el tag igual.
    `<Permiso_existente>${esc(s.permisoExistente)}</Permiso_existente>` +
    permisosXml +
    tag('Dst_cmp', s.dstCmp) +
    tag('Cliente', s.cliente) +
    tag('Cuit_pais_cliente', s.cuitPaisCliente) +
    tag('Domicilio_cliente', s.domicilioCliente) +
    tag('Id_impositivo', s.idImpositivo) +
    tag('Moneda_Id', s.monedaId) +
    tag('Moneda_ctz', s.monedaCtz > 0 ? fmt(s.monedaCtz, 6) : undefined) +
    tag('CanMisMonExt', s.canMisMonExt) +
    tag('Obs_comerciales', s.obsComerciales) +
    tag('Imp_total', fmt(s.impTotal)) +
    tag('Obs', s.obs) +
    cmpsAsocXml +
    tag('Forma_pago', s.formaPago) +
    tag('Incoterms', s.incoterms) +
    tag('Incoterms_Ds', s.incotermsDs) +
    tag('Idioma_cbte', s.idiomaCbte) +
    itemsXml +
    opcionalesXml +
    tag('Fecha_pago', s.fechaPago) +
    actividadesXml +
    '</Cmp>'
  );
}

export type ResultadoFex = {
  resultado: 'A' | 'R';
  cae: string | null;
  caeVto: string | null;
  cbteNro: number;
  /** "S" cuando el WS devolvio un CAE ya otorgado para el mismo Cmp.Id */
  reproceso: string;
  motivosObs: string;
  requestXml: string;
  respuesta: Record<string, unknown>;
};

/** Autoriza una factura E (o ND/NC del exterior) y devuelve el CAE. */
export async function autorizar(ctx: Contexto, s: SolicitudFex): Promise<ResultadoFex> {
  const problemas = validarSolicitudFex(s);
  if (problemas.length > 0) {
    throw new Error('El comprobante no cumple las validaciones de WSFEX:\n' + problemas.map((p) => `  - ${p}`).join('\n'));
  }

  const cmp = armarCmp(s);

  // Se graba el Id ANTES de enviar: si la respuesta no llega, el reintento con
  // el mismo Id recupera el CAE en lugar de generar un comprobante duplicado.
  guardarUltimoIdLocal(ctx.entorno, s.id);

  const r = await invocar(ctx, 'FEXAuthorize', { cuerpoExtra: cmp });
  const res = (r['FEXResultAuth'] ?? {}) as Record<string, unknown>;
  const resultado = (comoTexto(res['Resultado']).toUpperCase() || 'R') as 'A' | 'R';
  const motivosObs = comoTexto(res['Motivos_Obs']);

  if (resultado !== 'A') {
    throw new Error(
      `ARCA rechazo la factura E (Resultado=${resultado || 'vacio'}).` +
        (motivosObs ? `\nMotivos: ${motivosObs}` : ''),
    );
  }

  return {
    resultado,
    cae: comoTexto(res['Cae']) || null,
    caeVto: comoTexto(res['Fch_venc_Cae']) || null,
    cbteNro: comoNumero(res['Cbte_nro']) || s.cbteNro,
    reproceso: comoTexto(res['Reproceso']),
    motivosObs,
    requestXml: cmp,
    respuesta: r,
  };
}
