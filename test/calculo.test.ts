import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { calcularTotalesFe, calcularTotalesFex } from '../src/calculo.ts';
import { redondear, sumar, desglosarIva, parsearImporte } from '../src/num.ts';
import { formaPagoSugerida, TIPOS_CBTE } from '../src/tables.ts';
import { textoCtzEditable } from '../src/ui.ts';

const A = TIPOS_CBTE.A.codigo;
const B = TIPOS_CBTE.B.codigo;
const C = TIPOS_CBTE.C.codigo;

describe('num', () => {
  test('redondea half-up incluso en los casos binarios molestos', () => {
    assert.equal(redondear(1.005), 1.01);
    assert.equal(redondear(2.675), 2.68);
    assert.equal(redondear(0.145), 0.15);
    assert.equal(redondear(-1.005), -1.01);
  });

  test('suma sin arrastrar error de punto flotante', () => {
    assert.equal(sumar([0.1, 0.2]), 0.3);
    assert.equal(sumar(Array(10).fill(0.1)), 1);
  });

  test('desglosa IVA de un precio final', () => {
    const { neto, iva } = desglosarIva(121, 21);
    assert.equal(neto, 100);
    assert.equal(iva, 21);
    assert.equal(neto + iva, 121);
  });

  test('desglose siempre reconstruye el total exacto', () => {
    for (const total of [100, 121, 0.01, 999.99, 1234.56, 33.33]) {
      for (const alic of [10.5, 21, 27]) {
        const { neto, iva } = desglosarIva(total, alic);
        assert.equal(sumar([neto, iva]), total, `${total} al ${alic}%`);
      }
    }
  });

  test('acepta importes con coma decimal y separador de miles', () => {
    assert.equal(parsearImporte('1234,56'), 1234.56);
    assert.equal(parsearImporte('1.234,56'), 1234.56);
    assert.equal(parsearImporte('1234.56'), 1234.56);
    assert.equal(parsearImporte(' 100 '), 100);
    assert.equal(parsearImporte('1,234.56'), 1234.56);
  });

  test('toma un separador unico como decimal aunque lo sigan tres digitos', () => {
    // Regresion: ARCA devuelve la cotizacion como "1167.609" y el parser la
    // leia como 1167609, lo que hacia que el comprobante fuera rechazado por
    // superar en mas de 1 la cotizacion oficial (1604).
    assert.equal(parsearImporte('1167.609'), 1167.609);
    assert.equal(parsearImporte('1167,609'), 1167.609);
    assert.equal(parsearImporte('5120.125'), 5120.125);
  });

  test('toma un separador repetido como de miles', () => {
    assert.equal(parsearImporte('1.167.609'), 1167609);
    assert.equal(parsearImporte('1.234.567,89'), 1234567.89);
  });

  test('rechaza lo que no es un numero', () => {
    assert.throws(() => parsearImporte('abc'));
    assert.throws(() => parsearImporte(''));
    assert.throws(() => parsearImporte('.'));
  });
});

describe('factura A (precios netos)', () => {
  const totales = calcularTotalesFe(
    [
      { descripcion: 'Desarrollo', cantidad: 10, precioUnitario: 100, ivaId: 5 },
      { descripcion: 'Soporte', cantidad: 1, precioUnitario: 50, ivaId: 4 },
    ],
    { cbteTipo: A, modo: 'neto' },
  );

  test('el neto es la suma de los items', () => {
    assert.equal(totales.impNeto, 1050);
  });

  test('el IVA se calcula por alicuota', () => {
    // 1000 al 21% = 210; 50 al 10.5% = 5.25
    assert.equal(totales.impIVA, 215.25);
  });

  test('ImpTotal es exactamente la suma de los componentes (validacion 10048)', () => {
    const suma = sumar([
      totales.impTotConc,
      totales.impNeto,
      totales.impOpEx,
      totales.impTrib,
      totales.impIVA,
    ]);
    assert.equal(totales.impTotal, suma);
    assert.equal(totales.impTotal, 1265.25);
  });

  test('el array de IVA sale agrupado por alicuota y ordenado', () => {
    assert.deepEqual(totales.iva, [
      { id: 4, baseImp: 50, importe: 5.25 },
      { id: 5, baseImp: 1000, importe: 210 },
    ]);
  });
});

describe('factura A con varios items de la misma alicuota', () => {
  test('agrupa en una sola entrada del array de IVA (validacion 10021)', () => {
    const t = calcularTotalesFe(
      [
        { descripcion: 'a', cantidad: 1, precioUnitario: 100, ivaId: 5 },
        { descripcion: 'b', cantidad: 1, precioUnitario: 200, ivaId: 5 },
        { descripcion: 'c', cantidad: 1, precioUnitario: 300, ivaId: 5 },
      ],
      { cbteTipo: A, modo: 'neto' },
    );
    assert.equal(t.iva.length, 1);
    assert.deepEqual(t.iva[0], { id: 5, baseImp: 600, importe: 126 });
    assert.equal(t.impTotal, 726);
  });
});

describe('factura B (precios con IVA incluido)', () => {
  const totales = calcularTotalesFe(
    [{ descripcion: 'Producto', cantidad: 3, precioUnitario: 121, ivaId: 5 }],
    { cbteTipo: B, modo: 'final' },
  );

  test('desglosa neto e IVA desde el precio final', () => {
    assert.equal(totales.impNeto, 300);
    assert.equal(totales.impIVA, 63);
  });

  test('el total coincide con lo que paga el cliente', () => {
    assert.equal(totales.impTotal, 363);
  });
});

describe('factura C', () => {
  const totales = calcularTotalesFe(
    [
      { descripcion: 'Honorarios', cantidad: 1, precioUnitario: 50000 },
      { descripcion: 'Viaticos', cantidad: 2, precioUnitario: 1500 },
    ],
    { cbteTipo: C, modo: 'neto' },
  );

  test('ImpIVA es cero (validacion 10047)', () => {
    assert.equal(totales.impIVA, 0);
  });

  test('el array de IVA va vacio para no informarlo (validacion 10071)', () => {
    assert.deepEqual(totales.iva, []);
  });

  test('el importe entero va a ImpNeto', () => {
    assert.equal(totales.impNeto, 53000);
    assert.equal(totales.impTotal, 53000);
  });

  test('no exige alicuota en los items', () => {
    assert.doesNotThrow(() =>
      calcularTotalesFe([{ descripcion: 'x', cantidad: 1, precioUnitario: 1 }], {
        cbteTipo: C,
        modo: 'neto',
      }),
    );
  });
});

describe('errores de carga', () => {
  test('un comprobante sin items no se calcula', () => {
    assert.throws(() => calcularTotalesFe([], { cbteTipo: A, modo: 'neto' }), /no tiene items/);
  });

  test('factura A sin alicuota avisa cual es el item', () => {
    assert.throws(
      () =>
        calcularTotalesFe([{ descripcion: 'Consultoria', cantidad: 1, precioUnitario: 100 }], {
          cbteTipo: A,
          modo: 'neto',
        }),
      /Item 1 \("Consultoria"\): falta la alicuota/,
    );
  });

  test('cantidad cero se rechaza', () => {
    assert.throws(
      () => calcularTotalesFe([{ descripcion: 'x', cantidad: 0, precioUnitario: 10, ivaId: 5 }], { cbteTipo: A, modo: 'neto' }),
      /cantidad debe ser mayor a cero/,
    );
  });

  test('bonificacion mayor al item se rechaza', () => {
    assert.throws(
      () =>
        calcularTotalesFe(
          [{ descripcion: 'x', cantidad: 1, precioUnitario: 10, bonificacion: 20, ivaId: 5 }],
          { cbteTipo: A, modo: 'neto' },
        ),
      /bonificacion supera/,
    );
  });
});

describe('tributos', () => {
  test('ImpTrib entra en el total y no afecta la base de IVA', () => {
    const t = calcularTotalesFe(
      [
        { descripcion: 'item1', cantidad: 1, precioUnitario: 100, ivaId: 5 },
        { descripcion: 'item2', cantidad: 1, precioUnitario: 50, ivaId: 4 },
      ],
      { cbteTipo: A, modo: 'neto', tributos: [{ id: 2, desc: 'IIBB', baseImp: 150, alic: 5.2 }] },
    );
    // Es el ejemplo del manual WSFEv1: 150 neto, 26.25 IVA, 7.80 tributos, 184.05 total.
    assert.equal(t.impNeto, 150);
    assert.equal(t.impIVA, 26.25);
    assert.equal(t.impTrib, 7.8);
    assert.equal(t.impTotal, 184.05);
  });
});

describe('factura E', () => {
  test('suma los items sin IVA', () => {
    const t = calcularTotalesFex([
      { descripcion: 'Software development', cantidad: 160, umed: 7, precioUnitario: 55 },
      { descripcion: 'Code review', cantidad: 10, umed: 7, precioUnitario: 80 },
    ]);
    assert.equal(t.impTotal, 9600);
    assert.equal(t.items[0]?.totalItem, 8800);
    assert.equal(t.items[1]?.totalItem, 800);
  });

  test('Pro_total_item = precio * cantidad - bonificacion (validacion 1815)', () => {
    const t = calcularTotalesFex([
      { descripcion: 'x', cantidad: 3, umed: 7, precioUnitario: 100, bonificacion: 50 },
    ]);
    assert.equal(t.items[0]?.totalItem, 250);
    assert.equal(t.impTotal, 250);
  });

  test('maneja precios con 6 decimales', () => {
    const t = calcularTotalesFex([
      { descripcion: 'x', cantidad: 1000, umed: 7, precioUnitario: 0.123456 },
    ]);
    assert.equal(t.items[0]?.totalItem, 123.46);
  });

  test('con unidad 99 el item es una leyenda sin cantidad ni precio (validacion 1775)', () => {
    const t = calcularTotalesFex([
      { descripcion: 'Servicio', cantidad: 1, umed: 7, precioUnitario: 1000 },
      { descripcion: 'Descuento comercial', cantidad: 1, umed: 99, precioUnitario: -100 },
    ]);
    assert.equal(t.items[1]?.cantidad, 0);
    assert.equal(t.items[1]?.precioUnitario, 0);
    assert.equal(t.items[1]?.totalItem, -100);
    assert.equal(t.impTotal, 900);
  });

  test('Imp_total es la suma exacta de los Pro_total_item (validacion 1610)', () => {
    const t = calcularTotalesFex(
      Array.from({ length: 50 }, (_, i) => ({
        descripcion: `item ${i}`,
        cantidad: 3,
        umed: 7,
        precioUnitario: 33.33,
      })),
    );
    assert.equal(t.impTotal, sumar(t.items.map((it) => it.totalItem)));
  });
});

describe('formaPagoSugerida', () => {
  test('agrega la marca de divisa a la forma de pago recordada', () => {
    // Regresion: el valor recordado del historial pisaba la marca, de modo que
    // la factura salia sin el unico rastro impreso del cobro en divisa.
    assert.equal(
      formaPagoSugerida('Transferencia bancaria', true),
      'Transferencia bancaria - Moneda Extranjera',
    );
  });

  test('no la duplica si ya venia marcada', () => {
    assert.equal(
      formaPagoSugerida('Transferencia bancaria - Moneda Extranjera', true),
      'Transferencia bancaria - Moneda Extranjera',
    );
  });

  test('la quita cuando el cobro se convierte a pesos', () => {
    assert.equal(
      formaPagoSugerida('Transferencia bancaria - Moneda Extranjera', false),
      'Transferencia bancaria',
    );
  });

  test('respeta el limite de 50 caracteres de Forma_pago', () => {
    const larga = 'Transferencia bancaria a cuenta del exterior';
    assert.equal(formaPagoSugerida(larga, true), larga);
    assert.ok(formaPagoSugerida(larga, true).length <= 50);
  });
});

describe('la cotizacion sugerida sobrevive la ida y vuelta', () => {
  // Regresion: el default salia de formatearCtz(), que en es-AR escribe 1520
  // como "1.520"; al releerlo daba 1,52 y ARCA lo rechazaba con su propia
  // validacion 1667. Los enteros de cuatro cifras son el caso del dolar.
  const valores = [1, 1.5, 999, 1000, 1520, 1167.609, 1520.75, 9999.999999, 0.000001];

  for (const v of valores) {
    test(`${v}`, () => {
      assert.equal(parsearImporte(textoCtzEditable(v)), v);
    });
  }

  test('no lleva separador de miles, que es lo que lo volvia ambiguo', () => {
    assert.equal(textoCtzEditable(1520), '1520');
    assert.equal(textoCtzEditable(1234567.89), '1234567.89');
  });
});
