import { listarComprobantes } from './store.ts';
import type { ComprobanteRegistro, Entorno, ItemInput } from './types.ts';
import type { SolicitudFe } from './wsfev1.ts';
import type { SolicitudFex } from './wsfex.ts';
import type { ModoPrecio } from './calculo.ts';

// Valores por defecto tomados de la factura anterior al mismo cliente.
//
// No hace falta un almacen aparte: cada comprobante ya se guarda con la
// solicitud tal como se envio, asi que la factura anterior ES la plantilla de
// la siguiente. Eso tiene la ventaja de que lo que se repite es exactamente lo
// que ARCA autorizo, y no una copia que podria haber quedado desincronizada.

/** La ultima solicitud enviada para ese cliente y tipo de comprobante. */
export function ultimaSolicitud(
  clienteId: string,
  cbteTipo: number,
  entorno: Entorno,
): { registro: ComprobanteRegistro; deOtroEntorno: boolean } | undefined {
  const buscar = (e: Entorno) =>
    listarComprobantes(e)
      .filter((r) => r.clienteId === clienteId && r.cbteTipo === cbteTipo && r.resultado === 'A')
      .sort((a, b) => b.emitidoEn.localeCompare(a.emitidoEn))[0];

  const propio = buscar(entorno);
  if (propio) return { registro: propio, deOtroEntorno: false };

  // Si en este entorno no hay historia, sirve la del otro: son defaults, no
  // numeracion. Lo habitual es probar en homologacion y despues emitir de
  // verdad, y ahi repetir la carga a mano seria exactamente lo que se quiere
  // evitar. Se avisa de donde salieron.
  const otro: Entorno = entorno === 'homologacion' ? 'produccion' : 'homologacion';
  const ajeno = buscar(otro);
  return ajeno ? { registro: ajeno, deOtroEntorno: true } : undefined;
}

/** Vuelve de los items guardados al formato que se carga por prompt. */
export function itemsComoEntrada(items: readonly ItemInput[] | undefined): ItemInput[] {
  return (items ?? []).map((it) => ({
    descripcion: it.descripcion,
    codigo: it.codigo,
    cantidad: it.cantidad,
    umed: it.umed,
    precioUnitario: it.precioUnitario,
    bonificacion: it.bonificacion,
    ivaId: it.ivaId,
  }));
}

export type DefaultsFex = {
  tipoExpo?: 1 | 2 | 4;
  moneda?: string;
  formaPago?: string;
  incoterms?: string;
  idiomaCbte?: 1 | 2 | 3;
  obs?: string;
  /** Si el cobro va en la misma moneda extranjera: no suele cambiar de mes a mes */
  canMisMonExt?: 'S' | 'N';
  items: ItemInput[];
};

export function defaultsFex(reg: ComprobanteRegistro): DefaultsFex {
  const s = reg.request as SolicitudFex;
  return {
    tipoExpo: s.tipoExpo,
    moneda: s.monedaId,
    formaPago: s.formaPago,
    incoterms: s.incoterms,
    idiomaCbte: s.idiomaCbte,
    obs: s.obs,
    canMisMonExt: s.canMisMonExt,
    items: itemsComoEntrada(s.items),
  };
}

export type DefaultsFe = {
  concepto?: 1 | 2 | 3;
  modo?: ModoPrecio;
  items: ItemInput[];
};

export function defaultsFe(reg: ComprobanteRegistro): DefaultsFe {
  const s = reg.request as SolicitudFe;
  const items = s.totales?.items ?? [];
  return {
    concepto: s.concepto,
    // El modo no se guarda, pero se deduce: cargando precios netos el neto del
    // item coincide con su total; cargando precios finales, es menor.
    modo: items.some((it) => it.neto < it.totalItem) ? 'final' : 'neto',
    items: itemsComoEntrada(items),
  };
}

/** Resumen de una linea para mostrar de donde vienen los defaults. */
export function describirOrigen(reg: ComprobanteRegistro, deOtroEntorno: boolean): string {
  const nro = `${String(reg.ptoVta).padStart(5, '0')}-${String(reg.cbteNro).padStart(8, '0')}`;
  const fecha = `${reg.fecha.slice(6, 8)}/${reg.fecha.slice(4, 6)}/${reg.fecha.slice(0, 4)}`;
  return `${reg.cbteTipoNombre} ${nro} del ${fecha}` + (deOtroEntorno ? ` (de ${reg.entorno})` : '');
}
