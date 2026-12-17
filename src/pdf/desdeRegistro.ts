import { COND_IVA_RECEPTOR, TIPOS_DOC, TIPOS_EXPO, IDIOMAS, tipoCbtePorCodigo } from '../tables.ts';
import type { Cliente, ComprobanteRegistro } from '../types.ts';
import type { SolicitudFe } from '../wsfev1.ts';
import type { SolicitudFex } from '../wsfex.ts';
import type { DatosEmisor, DatosFactura } from './factura.ts';

// Traduce un comprobante guardado a los datos que necesita la representacion
// impresa. El registro guarda la solicitud tal como se envio, asi que el PDF
// se arma siempre desde lo que realmente se autorizo y no desde un recalculo.

/** Tipos de documento que el QR admite para el receptor (RG 4892). */
const TIPO_DOC_QR: Record<number, true> = { 80: true, 86: true, 96: true };

export function datosDesdeRegistro(
  reg: ComprobanteRegistro,
  cliente: Cliente | undefined,
  emisor: DatosEmisor,
  extras: { paisNombre?: string; umed?: Map<number, string> } = {},
): DatosFactura {
  const letra = tipoCbtePorCodigo(reg.cbteTipo)?.clave ?? String(reg.cbteTipo);
  const comun = {
    letra: letra === 'NDE' ? 'E' : letra === 'NCE' ? 'E' : letra,
    tipoCbte: reg.cbteTipo,
    nombreCbte: reg.cbteTipoNombre,
    ptoVta: reg.ptoVta,
    cbteNro: reg.cbteNro,
    fecha: reg.fecha,
    emisor,
    moneda: reg.moneda,
    cotizacion: reg.cotizacion,
    cae: reg.cae ?? '',
    caeVto: reg.caeVto ?? '',
  };

  if (reg.servicio === 'wsfex') {
    const s = reg.request as SolicitudFex;
    const cl = cliente?.tipo === 'exterior' ? cliente : undefined;
    return {
      ...comun,
      receptor: {
        nombre: s.cliente,
        tipoDoc: s.idImpositivo ? 'Id. impositivo' : 'CUIT país',
        nroDoc: s.idImpositivo ?? s.cuitPaisCliente ?? '-',
        // El receptor de una exportacion no esta alcanzado por el IVA local.
        condicionIva: 'Cliente del Exterior',
        domicilio: s.domicilioCliente,
        // El QR lleva el CUIT de pais, no el Id impositivo: es lo que informa
        // Comprobantes en Linea y sin eso el validador dice que esta incompleto.
        ...(s.cuitPaisCliente ? { docQr: { tipo: 80, nro: s.cuitPaisCliente } } : {}),
      },
      items: s.items.map((it) => ({ ...it, umedNombre: extras.umed?.get(it.umed ?? 7) })),
      impNeto: s.impTotal,
      impIVA: 0,
      impTrib: 0,
      impTotal: s.impTotal,
      iva: [],
      condicionVenta: s.formaPago ?? '-',
      vtoPago: s.fechaPago,
      observaciones: s.obs,
      exportacion: {
        tipoExpo: TIPOS_EXPO.find((t) => t.id === s.tipoExpo)?.desc ?? String(s.tipoExpo),
        paisDestino: extras.paisNombre ?? `código ${s.dstCmp}`,
        incoterms: s.incoterms,
        idioma: IDIOMAS.find((i) => i.id === s.idiomaCbte)?.desc ?? String(s.idiomaCbte),
        idiomaId: s.idiomaCbte,
      },
      ...(cl?.email ? {} : {}),
    };
  }

  const s = reg.request as SolicitudFe;
  const cl = cliente?.tipo === 'nacional' ? cliente : undefined;
  return {
    ...comun,
    receptor: {
      nombre: reg.clienteNombre,
      tipoDoc: TIPOS_DOC.find((t) => t.id === s.docTipo)?.desc ?? `Doc. ${s.docTipo}`,
      nroDoc: s.docNro,
      condicionIva:
        COND_IVA_RECEPTOR.find((t) => t.id === s.condicionIvaReceptorId)?.desc ??
        String(s.condicionIvaReceptorId),
      domicilio: cl?.domicilio ?? '-',
      ...(TIPO_DOC_QR[s.docTipo] && s.docNro
        ? { docQr: { tipo: s.docTipo, nro: String(s.docNro) } }
        : {}),
    },
    items: s.totales.items.map((it) => ({ ...it, umedNombre: extras.umed?.get(it.umed ?? 7) })),
    impNeto: s.totales.impNeto,
    impIVA: s.totales.impIVA,
    impTrib: s.totales.impTrib,
    impTotal: s.totales.impTotal,
    iva: s.totales.iva,
    condicionVenta: 'Contado',
    periodoDesde: s.fchServDesde,
    periodoHasta: s.fchServHasta,
    vtoPago: s.fchVtoPago,
  };
}

/**
 * El emisor que corresponde imprimir: el que quedo congelado al emitir, o la
 * configuracion actual para los comprobantes anteriores a ese cambio. Un
 * comprobante ya autorizado no deberia cambiar porque el emisor se mudo.
 */
export function emisorDeRegistro(
  reg: Pick<ComprobanteRegistro, 'emisor'>,
  config: Parameters<typeof emisorDesdeConfig>[0],
): DatosEmisor {
  return reg.emisor ?? emisorDesdeConfig(config);
}

export function emisorDesdeConfig(config: {
  razonSocial: string;
  cuit: string;
  domicilio: string;
  condicionIva: string;
  ingresosBrutos: string;
  inicioActividades: string;
}): DatosEmisor {
  return {
    razonSocial: config.razonSocial,
    cuit: config.cuit,
    domicilio: config.domicilio,
    condicionIva: config.condicionIva,
    ingresosBrutos: config.ingresosBrutos,
    inicioActividades: config.inicioActividades,
  };
}
