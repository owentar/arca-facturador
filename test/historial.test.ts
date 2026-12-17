import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { defaultsFe, defaultsFex, itemsComoEntrada, describirOrigen } from '../src/historial.ts';
import { calcularTotalesFe, calcularTotalesFex } from '../src/calculo.ts';
import type { ComprobanteRegistro } from '../src/types.ts';

function registro(over: Partial<ComprobanteRegistro>): ComprobanteRegistro {
  return {
    id: 'x', entorno: 'homologacion', servicio: 'wsfev1', clienteId: 'c', clienteNombre: 'C',
    cbteTipo: 1, cbteTipoNombre: 'Factura A', ptoVta: 1, cbteNro: 7, fecha: '20261006',
    moneda: 'PES', cotizacion: 1, impTotal: 0, resultado: 'A', cae: '1', caeVto: '20261016',
    observaciones: [], errores: [], emitidoEn: new Date().toISOString(),
    request: {}, response: {}, ...over,
  };
}

describe('defaults de la factura anterior (A/B/C)', () => {
  const totales = calcularTotalesFe(
    [
      { descripcion: 'Desarrollo', cantidad: 80, precioUnitario: 45000, ivaId: 5 },
      { descripcion: 'Soporte', cantidad: 1, precioUnitario: 350000, ivaId: 4 },
    ],
    { cbteTipo: 1, modo: 'neto' },
  );
  const reg = registro({ request: { concepto: 2, totales } });

  test('recupera el concepto', () => {
    assert.equal(defaultsFe(reg).concepto, 2);
  });

  test('recupera los items con descripcion, cantidad, precio y alicuota', () => {
    const items = defaultsFe(reg).items;
    assert.equal(items.length, 2);
    assert.deepEqual(
      items.map((i) => [i.descripcion, i.cantidad, i.precioUnitario, i.ivaId]),
      [['Desarrollo', 80, 45000, 5], ['Soporte', 1, 350000, 4]],
    );
  });

  test('deduce que los precios eran netos', () => {
    assert.equal(defaultsFe(reg).modo, 'neto');
  });

  test('deduce que los precios ya incluian IVA', () => {
    const conIva = calcularTotalesFe(
      [{ descripcion: 'x', cantidad: 1, precioUnitario: 121, ivaId: 5 }],
      { cbteTipo: 6, modo: 'final' },
    );
    assert.equal(defaultsFe(registro({ request: { concepto: 1, totales: conIva } })).modo, 'final');
  });

  test('una factura C, sin IVA, no rompe', () => {
    const sinIva = calcularTotalesFe(
      [{ descripcion: 'Honorarios', cantidad: 1, precioUnitario: 50000 }],
      { cbteTipo: 11, modo: 'neto' },
    );
    const d = defaultsFe(registro({ request: { concepto: 2, totales: sinIva } }));
    assert.equal(d.items.length, 1);
    assert.equal(d.items[0]?.ivaId, undefined);
  });

  test('un registro sin items no explota', () => {
    assert.deepEqual(defaultsFe(registro({ request: {} })).items, []);
  });
});

describe('defaults de la factura anterior (E)', () => {
  const totales = calcularTotalesFex([
    { descripcion: 'Software development services', cantidad: 160, umed: 7, precioUnitario: 65 },
  ]);
  const reg = registro({
    servicio: 'wsfex', cbteTipo: 19, cbteTipoNombre: 'Factura E (Exportacion)',
    request: {
      tipoExpo: 2, monedaId: 'DOL', formaPago: 'Wire transfer', incoterms: undefined,
      idiomaCbte: 2, obs: 'Export of services', items: totales.items,
    },
  });

  test('recupera lo que no cambia entre facturas', () => {
    const d = defaultsFex(reg);
    assert.equal(d.tipoExpo, 2);
    assert.equal(d.moneda, 'DOL');
    assert.equal(d.formaPago, 'Wire transfer');
    assert.equal(d.idiomaCbte, 2);
    assert.equal(d.obs, 'Export of services');
  });

  test('recupera los items con su unidad de medida', () => {
    const items = defaultsFex(reg).items;
    assert.deepEqual(
      items.map((i) => [i.descripcion, i.cantidad, i.umed, i.precioUnitario]),
      [['Software development services', 160, 7, 65]],
    );
  });

  test('NO arrastra la cotizacion: cambia todos los dias', () => {
    const d = defaultsFex(reg) as Record<string, unknown>;
    assert.ok(!('cotizacion' in d) && !('monedaCtz' in d));
  });
});

describe('conversion de items', () => {
  test('conserva solo los campos que se vuelven a preguntar', () => {
    const calculado = calcularTotalesFex([
      { descripcion: 'x', cantidad: 2, umed: 7, precioUnitario: 10, bonificacion: 1 },
    ]).items;
    const entrada = itemsComoEntrada(calculado);
    assert.deepEqual(entrada[0], {
      descripcion: 'x', codigo: undefined, cantidad: 2, umed: 7,
      precioUnitario: 10, bonificacion: 1, ivaId: undefined,
    });
    // Los importes calculados no se arrastran: se recalculan al emitir.
    assert.ok(!('totalItem' in (entrada[0] as object)));
    assert.ok(!('neto' in (entrada[0] as object)));
  });

  test('tolera que no haya items', () => {
    assert.deepEqual(itemsComoEntrada(undefined), []);
  });
});

describe('origen de los defaults', () => {
  test('describe el comprobante del que salieron', () => {
    assert.equal(
      describirOrigen(registro({ ptoVta: 1, cbteNro: 42, fecha: '20260901' }), false),
      'Factura A 00001-00000042 del 01/09/2026',
    );
  });

  test('aclara cuando vienen del otro entorno', () => {
    assert.match(describirOrigen(registro({}), true), /\(de homologacion\)$/);
  });
});
