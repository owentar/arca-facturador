import { aDecimal, aEntero, desglosarIva, redondear, sumar } from './num.ts';
import { alicuotaPorId, TIPOS_CBTE } from './tables.ts';
import type { ItemInput } from './types.ts';

// Calculo de importes de un comprobante.
//
// La regla de oro es la validacion 10048 de WSFEv1:
//   ImpTotal = ImpTotConc + ImpNeto + ImpOpEx + ImpTrib + ImpIVA
// y la 1815 de WSFEX:
//   Pro_total_item = Pro_precio_uni * Pro_qty - Pro_bonificacion
//
// Por eso ImpTotal nunca se calcula aparte: siempre sale de sumar los
// componentes ya redondeados, de modo que la igualdad sea exacta y no quede
// apoyada en la tolerancia del 0.01% que concede ARCA.

export type Tributo = {
  /** Ver `arca params tributos` */
  id: number;
  desc?: string;
  baseImp: number;
  alic: number;
};

export type ItemCalculado = {
  descripcion: string;
  codigo?: string;
  cantidad: number;
  umed?: number;
  precioUnitario: number;
  bonificacion: number;
  ivaId?: number;
  /** precio * cantidad - bonificacion, en la base que corresponda al tipo de comprobante */
  totalItem: number;
  neto: number;
  iva: number;
};

export type TotalesFe = {
  items: ItemCalculado[];
  impNeto: number;
  impIVA: number;
  impTrib: number;
  impOpEx: number;
  impTotConc: number;
  impTotal: number;
  /** Array <Iva> agrupado por alicuota. Vacio en facturas C. */
  iva: { id: number; baseImp: number; importe: number }[];
  tributos: Tributo[];
};

export type ModoPrecio = 'neto' | 'final';

/**
 * Calcula los totales de una factura A, B o C.
 *
 * @param modo  'neto' si los precios ingresados son sin IVA (lo habitual en A),
 *              'final' si ya lo incluyen (lo habitual en B a consumidor final).
 *              En factura C el modo es irrelevante: no se discrimina IVA.
 */
export function calcularTotalesFe(
  entrada: ItemInput[],
  opciones: { cbteTipo: number; modo: ModoPrecio; tributos?: Tributo[] },
): TotalesFe {
  const { cbteTipo, modo } = opciones;
  const esC = cbteTipo === TIPOS_CBTE.C.codigo;

  if (entrada.length === 0) throw new Error('El comprobante no tiene items.');

  const items: ItemCalculado[] = entrada.map((it, i) => {
    if (it.cantidad <= 0) throw new Error(`Item ${i + 1}: la cantidad debe ser mayor a cero.`);
    if (it.precioUnitario < 0) throw new Error(`Item ${i + 1}: el precio no puede ser negativo.`);

    const bonificacion = redondear(it.bonificacion ?? 0);
    const brutoEnt = Math.round(aEntero(it.precioUnitario, 6) * it.cantidad / 10_000);
    const totalItem = aDecimal(brutoEnt - aEntero(bonificacion));
    if (totalItem < 0) throw new Error(`Item ${i + 1}: la bonificacion supera el importe del item.`);

    if (esC) {
      // Factura C: el array de IVA no se informa (validacion 10071) y ImpIVA
      // debe ser cero (10047). El importe entero va a ImpNeto.
      return { ...it, bonificacion, totalItem, neto: totalItem, iva: 0 };
    }

    if (it.ivaId === undefined) {
      throw new Error(`Item ${i + 1} ("${it.descripcion}"): falta la alicuota de IVA.`);
    }
    const alicuota = alicuotaPorId(it.ivaId);

    if (modo === 'final') {
      const { neto, iva } = desglosarIva(totalItem, alicuota);
      return { ...it, bonificacion, totalItem, neto, iva };
    }
    const iva = aDecimal(Math.round((aEntero(totalItem) * alicuota) / 100));
    return { ...it, bonificacion, totalItem, neto: totalItem, iva };
  });

  const impNeto = sumar(items.map((i) => i.neto));
  const impIVA = esC ? 0 : sumar(items.map((i) => i.iva));

  const tributos = (opciones.tributos ?? []).map((t) => ({
    ...t,
    baseImp: redondear(t.baseImp),
    alic: redondear(t.alic, 2),
  }));
  const impTrib = sumar(tributos.map((t) => aDecimal(Math.round((aEntero(t.baseImp) * t.alic) / 100))));

  // Esta herramienta no maneja operaciones exentas ni no gravadas por item;
  // si hicieran falta, van en ImpOpEx / ImpTotConc y aca quedan en cero.
  const impOpEx = 0;
  const impTotConc = 0;
  const impTotal = sumar([impTotConc, impNeto, impOpEx, impTrib, impIVA]);

  // El array <Iva> se agrupa por alicuota: ARCA rechaza ids repetidos (10021).
  const porAlicuota = new Map<number, { baseImp: number; importe: number }>();
  if (!esC) {
    for (const it of items) {
      const id = it.ivaId as number;
      const acc = porAlicuota.get(id) ?? { baseImp: 0, importe: 0 };
      porAlicuota.set(id, {
        baseImp: aDecimal(aEntero(acc.baseImp) + aEntero(it.neto)),
        importe: aDecimal(aEntero(acc.importe) + aEntero(it.iva)),
      });
    }
  }
  const iva = [...porAlicuota.entries()]
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => a.id - b.id);

  return { items, impNeto, impIVA, impTrib, impOpEx, impTotConc, impTotal, iva, tributos };
}

export type TotalesFex = {
  items: ItemCalculado[];
  impTotal: number;
};

/**
 * Calcula los totales de una factura E. No hay IVA: la exportacion no esta
 * alcanzada, asi que Imp_total es la suma llana de los Pro_total_item (1610).
 */
export function calcularTotalesFex(entrada: ItemInput[]): TotalesFex {
  if (entrada.length === 0) throw new Error('El comprobante no tiene items.');

  const items: ItemCalculado[] = entrada.map((it, i) => {
    const umed = it.umed ?? 7;
    const esLeyenda = umed === 0 || umed === 97 || umed === 99;

    if (esLeyenda) {
      // Validacion 1775: con umed 0/97/99 la cantidad, el precio y la
      // bonificacion deben ser cero o no informarse.
      return {
        ...it,
        umed,
        cantidad: 0,
        precioUnitario: 0,
        bonificacion: 0,
        totalItem: redondear(it.precioUnitario || 0),
        neto: 0,
        iva: 0,
      };
    }

    if (it.cantidad <= 0) throw new Error(`Item ${i + 1}: la cantidad debe ser mayor a cero (1780).`);
    if (it.precioUnitario < 0) throw new Error(`Item ${i + 1}: el precio no puede ser negativo (1800).`);

    const bonificacion = redondear(it.bonificacion ?? 0, 6);
    const brutoEnt = Math.round((aEntero(it.precioUnitario, 6) * it.cantidad) / 10_000);
    const totalItem = aDecimal(brutoEnt - aEntero(bonificacion));
    if (totalItem < 0) throw new Error(`Item ${i + 1}: la bonificacion supera el importe del item (1812).`);

    return { ...it, umed, bonificacion, totalItem, neto: totalItem, iva: 0 };
  });

  return { items, impTotal: sumar(items.map((i) => i.totalItem)) };
}
