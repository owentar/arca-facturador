import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { armarDetalle, type SolicitudFe } from '../src/wsfev1.ts';
import { armarCmp, validarSolicitudFex, type SolicitudFex } from '../src/wsfex.ts';
import { calcularTotalesFe, calcularTotalesFex } from '../src/calculo.ts';
import { TIPOS_CBTE } from '../src/tables.ts';
import { tag, esc } from '../src/soap.ts';
import { normalizarFecha, fechaLegible, sumarDias } from '../src/ui.ts';

/** Devuelve los nombres de tag de primer nivel, en orden de aparicion. */
function ordenDeTags(xml: string, dentroDe: string): string[] {
  const inicio = xml.indexOf(`<${dentroDe}>`) + dentroDe.length + 2;
  const fin = xml.lastIndexOf(`</${dentroDe}>`);
  const interno = xml.slice(inicio, fin);
  const nombres: string[] = [];
  let profundidad = 0;
  for (const m of interno.matchAll(/<(\/?)([A-Za-z_][\w.-]*)>/g)) {
    const cierra = m[1] === '/';
    const nombre = m[2] as string;
    if (!cierra) {
      if (profundidad === 0) nombres.push(nombre);
      profundidad++;
    } else {
      profundidad--;
    }
  }
  return nombres;
}

describe('serializacion XML', () => {
  test('escapa los caracteres que romperian el documento', () => {
    assert.equal(esc('Jones & Sons <"tag">'), 'Jones &amp; Sons &lt;&quot;tag&quot;&gt;');
  });

  test('omite el tag cuando el valor es nulo o vacio', () => {
    assert.equal(tag('X', null), '');
    assert.equal(tag('X', undefined), '');
    assert.equal(tag('X', ''), '');
    assert.equal(tag('X', 0), '<X>0</X>');
  });
});

describe('WSFEv1 — FECAEDetRequest', () => {
  const base = (cbteTipo: number, concepto: 1 | 2 | 3 = 1): SolicitudFe => ({
    cbteTipo,
    ptoVta: 1,
    cbteNro: 42,
    concepto,
    docTipo: 80,
    docNro: '30111111118',
    condicionIvaReceptorId: 1,
    fecha: '20261006',
    monId: 'PES',
    monCotiz: 1,
    totales: calcularTotalesFe(
      [{ descripcion: 'Servicio', cantidad: 1, precioUnitario: 1000, ivaId: 5 }],
      { cbteTipo, modo: 'neto' },
    ),
  });

  test('respeta el orden del xsd:sequence del manual', () => {
    const xml = armarDetalle(base(TIPOS_CBTE.A.codigo));
    const esperado = [
      'Concepto', 'DocTipo', 'DocNro', 'CbteDesde', 'CbteHasta', 'CbteFch',
      'ImpTotal', 'ImpTotConc', 'ImpNeto', 'ImpOpEx', 'ImpTrib', 'ImpIVA',
      'MonId', 'MonCotiz', 'CondicionIVAReceptorId', 'Iva',
    ];
    assert.deepEqual(ordenDeTags(xml, 'FECAEDetRequest'), esperado);
  });

  test('siempre incluye CondicionIVAReceptorId (RG 5616, validacion 10246)', () => {
    const xml = armarDetalle(base(TIPOS_CBTE.B.codigo));
    assert.match(xml, /<CondicionIVAReceptorId>1<\/CondicionIVAReceptorId>/);
  });

  test('los importes van con dos decimales y punto', () => {
    const xml = armarDetalle(base(TIPOS_CBTE.A.codigo));
    assert.match(xml, /<ImpNeto>1000\.00<\/ImpNeto>/);
    assert.match(xml, /<ImpIVA>210\.00<\/ImpIVA>/);
    assert.match(xml, /<ImpTotal>1210\.00<\/ImpTotal>/);
  });

  test('factura C no lleva el bloque <Iva> (validacion 10071)', () => {
    const s = base(TIPOS_CBTE.C.codigo);
    s.totales = calcularTotalesFe([{ descripcion: 'x', cantidad: 1, precioUnitario: 1000 }], {
      cbteTipo: TIPOS_CBTE.C.codigo,
      modo: 'neto',
    });
    const xml = armarDetalle(s);
    assert.doesNotMatch(xml, /<Iva>/);
    assert.match(xml, /<ImpIVA>0\.00<\/ImpIVA>/);
  });

  test('concepto 1 no manda fechas de servicio aunque vengan cargadas', () => {
    const s = base(TIPOS_CBTE.A.codigo, 1);
    s.fchServDesde = '20261001';
    s.fchServHasta = '20261031';
    s.fchVtoPago = '20261110';
    const xml = armarDetalle(s);
    assert.doesNotMatch(xml, /FchServDesde/);
    assert.doesNotMatch(xml, /FchVtoPago/);
  });

  test('concepto 2 manda las fechas de servicio', () => {
    const s = base(TIPOS_CBTE.A.codigo, 2);
    s.fchServDesde = '20261001';
    s.fchServHasta = '20261031';
    s.fchVtoPago = '20261110';
    const xml = armarDetalle(s);
    assert.match(xml, /<FchServDesde>20261001<\/FchServDesde>/);
    assert.match(xml, /<FchServHasta>20261031<\/FchServHasta>/);
    assert.match(xml, /<FchVtoPago>20261110<\/FchVtoPago>/);
  });

  test('CbteDesde y CbteHasta son iguales: se emite de a un comprobante', () => {
    const xml = armarDetalle(base(TIPOS_CBTE.A.codigo));
    assert.match(xml, /<CbteDesde>42<\/CbteDesde><CbteHasta>42<\/CbteHasta>/);
  });
});

// --- WSFEX ---------------------------------------------------------------

function solicitudE(over: Partial<SolicitudFex> = {}): SolicitudFex {
  const totales = calcularTotalesFex([
    { descripcion: 'Software development services', cantidad: 100, umed: 7, precioUnitario: 60 },
  ]);
  return {
    id: 1001,
    fecha: '20261006',
    cbteTipo: 19,
    ptoVta: 3,
    cbteNro: 7,
    tipoExpo: 2,
    permisoExistente: '',
    permisos: [],
    dstCmp: 212,
    cliente: 'ACME Inc',
    domicilioCliente: '1 Infinite Loop, Cupertino CA',
    idImpositivo: 'US-99-1234567',
    monedaId: 'DOL',
    monedaCtz: 1450.5,
    impTotal: totales.impTotal,
    formaPago: 'Wire transfer',
    idiomaCbte: 2,
    items: totales.items,
    fechaPago: '20261106',
    ...over,
  };
}

describe('WSFEX — bloque <Cmp>', () => {
  test('respeta el orden del xsd:sequence del manual', () => {
    const xml = armarCmp(solicitudE());
    const esperado = [
      'Id', 'Fecha_cbte', 'Cbte_Tipo', 'Punto_vta', 'Cbte_nro', 'Tipo_expo',
      'Permiso_existente', 'Dst_cmp', 'Cliente', 'Domicilio_cliente',
      'Id_impositivo', 'Moneda_Id', 'Moneda_ctz', 'Imp_total', 'Forma_pago',
      'Idioma_cbte', 'Items', 'Fecha_pago',
    ];
    assert.deepEqual(ordenDeTags(xml, 'Cmp'), esperado);
  });

  test('Permiso_existente va aunque este vacio: es obligatorio con valor nulo admitido', () => {
    const xml = armarCmp(solicitudE());
    assert.match(xml, /<Permiso_existente><\/Permiso_existente>/);
  });

  test('Cbte_Tipo lleva T mayuscula en <Cmp> (el manual usa otra capitalizacion en Cmp_asoc)', () => {
    const xml = armarCmp(solicitudE({ cmpsAsoc: [{ cbteTipo: 19, ptoVta: 3, nro: 1 }], cbteTipo: 21, fechaPago: undefined }));
    assert.match(xml, /<Cbte_Tipo>21<\/Cbte_Tipo>/);
    assert.match(xml, /<Cmp_asoc><Cbte_tipo>19<\/Cbte_tipo>/);
  });

  test('cantidades y precios van con 6 decimales', () => {
    const xml = armarCmp(solicitudE());
    assert.match(xml, /<Pro_qty>100\.000000<\/Pro_qty>/);
    assert.match(xml, /<Pro_precio_uni>60\.000000<\/Pro_precio_uni>/);
    assert.match(xml, /<Pro_total_item>6000\.00<\/Pro_total_item>/);
  });

  test('un item leyenda (umed 99) no lleva cantidad ni precio', () => {
    const totales = calcularTotalesFex([
      { descripcion: 'Service', cantidad: 1, umed: 7, precioUnitario: 1000 },
      { descripcion: 'Volume discount', cantidad: 1, umed: 99, precioUnitario: -100 },
    ]);
    const xml = armarCmp(solicitudE({ items: totales.items, impTotal: totales.impTotal }));
    const segundoItem = xml.split('<Item>')[2] ?? '';
    assert.doesNotMatch(segundoItem, /Pro_qty/);
    assert.doesNotMatch(segundoItem, /Pro_precio_uni/);
    assert.match(segundoItem, /<Pro_umed>99<\/Pro_umed>/);
    assert.match(segundoItem, /<Pro_total_item>-100\.00<\/Pro_total_item>/);
  });

  test('escapa el nombre del cliente sin romper el XML', () => {
    const xml = armarCmp(solicitudE({ cliente: 'Smith & Wesson "Ltd"' }));
    assert.match(xml, /<Cliente>Smith &amp; Wesson &quot;Ltd&quot;<\/Cliente>/);
  });
});

describe('WSFEX — validaciones previas al envio', () => {
  const sinProblemas = (s: SolicitudFex) => assert.deepEqual(validarSolicitudFex(s), []);
  const conProblema = (s: SolicitudFex, patron: RegExp) => {
    const p = validarSolicitudFex(s);
    assert.ok(p.some((x) => patron.test(x)), `esperaba un problema que matchee ${patron}, hubo: ${JSON.stringify(p)}`);
  };

  test('una factura E de servicios bien armada pasa', () => {
    sinProblemas(solicitudE());
  });

  test('exige Cuit_pais_cliente o Id_impositivo (1580)', () => {
    conProblema(solicitudE({ idImpositivo: undefined, cuitPaisCliente: undefined }), /1580/);
    sinProblemas(solicitudE({ idImpositivo: undefined, cuitPaisCliente: '50000000016' }));
  });

  test('exige forma de pago en factura E (1620)', () => {
    conProblema(solicitudE({ formaPago: '' }), /1620/);
  });

  test('exige incoterms en exportacion de bienes (1640)', () => {
    conProblema(solicitudE({ tipoExpo: 1, permisoExistente: 'N', fechaPago: undefined }), /1640/);
    sinProblemas(solicitudE({ tipoExpo: 1, permisoExistente: 'N', incoterms: 'FOB', fechaPago: undefined }));
  });

  test('exige fecha de pago en exportacion de servicios (1672)', () => {
    conProblema(solicitudE({ fechaPago: undefined }), /1672/);
  });

  test('rechaza fecha de pago anterior al comprobante (1674)', () => {
    conProblema(solicitudE({ fechaPago: '20260101' }), /1674/);
  });

  test('prohibe fecha de pago en notas de credito (1673)', () => {
    conProblema(
      solicitudE({ cbteTipo: 21, formaPago: '', cmpsAsoc: [{ cbteTipo: 19, ptoVta: 3, nro: 1 }] }),
      /1673/,
    );
  });

  test('tabla de permisos de embarque (1550 / 1720 / 1736)', () => {
    // Bienes con despacho: hay que informar el permiso.
    conProblema(solicitudE({ tipoExpo: 1, incoterms: 'FOB', permisoExistente: 'S', fechaPago: undefined }), /1720/);
    sinProblemas(
      solicitudE({
        tipoExpo: 1,
        incoterms: 'FOB',
        permisoExistente: 'S',
        permisos: [{ idPermiso: '25001ABCD123456A', dstMerc: 212 }],
        fechaPago: undefined,
      }),
    );
    // Bienes sin despacho: no se mandan permisos.
    conProblema(
      solicitudE({
        tipoExpo: 1, incoterms: 'FOB', permisoExistente: 'N',
        permisos: [{ idPermiso: '25001ABCD123456A', dstMerc: 212 }], fechaPago: undefined,
      }),
      /1720/,
    );
    // Servicios: el campo va vacio y sin permisos.
    conProblema(solicitudE({ permisoExistente: 'N' }), /1550/);
    conProblema(solicitudE({ permisos: [{ idPermiso: '25001ABCD123456A', dstMerc: 212 }] }), /1736/);
  });

  test('con moneda PES la cotizacion debe ser 1 (1601)', () => {
    conProblema(solicitudE({ monedaId: 'PES', monedaCtz: 1450 }), /1601/);
    sinProblemas(solicitudE({ monedaId: 'PES', monedaCtz: 1 }));
  });

  test('con moneda PES no se informa CanMisMonExt (1605)', () => {
    conProblema(solicitudE({ monedaId: 'PES', monedaCtz: 1, canMisMonExt: 'S' }), /1605/);
  });

  test('las ND/NC de servicios exigen comprobante asociado (2047)', () => {
    conProblema(solicitudE({ cbteTipo: 20, formaPago: '', fechaPago: undefined }), /2047/);
  });

  test('controla los largos maximos de los campos de texto', () => {
    conProblema(solicitudE({ cliente: 'x'.repeat(201) }), /1651/);
    conProblema(solicitudE({ domicilioCliente: 'x'.repeat(301) }), /1661/);
    conProblema(solicitudE({ incotermsDs: 'x'.repeat(21) }), /1642/);
  });

  test('controla los rangos de punto de venta y numero (1510 / 1520)', () => {
    conProblema(solicitudE({ ptoVta: 99999 }), /1510/);
    conProblema(solicitudE({ cbteNro: 0 }), /1520/);
  });
});

describe('fechas', () => {
  test('normaliza los tres formatos de entrada', () => {
    assert.equal(normalizarFecha('06/10/2026'), '20261006');
    assert.equal(normalizarFecha('6/10/2026'), '20261006');
    assert.equal(normalizarFecha('2026-10-06'), '20261006');
    assert.equal(normalizarFecha('20261006'), '20261006');
  });

  test('rechaza lo que no parece una fecha', () => {
    assert.throws(() => normalizarFecha('ayer'), /Fecha invalida/);
  });

  test('formatea para mostrar', () => {
    assert.equal(fechaLegible('20261006'), '06/10/2026');
  });

  test('suma dias cruzando fin de mes y de ano', () => {
    assert.equal(sumarDias('20261006', 30), '20261105');
    assert.equal(sumarDias('20261231', 1), '20270101');
  });
});

describe('WSFEX — cobro en la misma moneda extranjera (CanMisMonExt)', () => {
  const base = () => solicitudE({ canMisMonExt: 'S' as const });

  test('con CanMisMonExt="S" la cotizacion puede omitirse (1602)', () => {
    assert.deepEqual(validarSolicitudFex({ ...base(), monedaCtz: 0 }), []);
  });

  test('sin CanMisMonExt la cotizacion sigue siendo obligatoria (1602)', () => {
    const p = validarSolicitudFex(solicitudE({ monedaCtz: 0 }));
    assert.ok(p.some((x) => /1602/.test(x)), JSON.stringify(p));
  });

  test('no se informa con moneda PES (1605)', () => {
    const p = validarSolicitudFex(solicitudE({ monedaId: 'PES', monedaCtz: 1, canMisMonExt: 'S' }));
    assert.ok(p.some((x) => /1605/.test(x)), JSON.stringify(p));
  });

  test('no se informa en notas de credito o debito (1605)', () => {
    const p = validarSolicitudFex({
      ...base(), cbteTipo: 21, formaPago: '', fechaPago: undefined,
      cmpsAsoc: [{ cbteTipo: 19, ptoVta: 3, nro: 1 }],
    });
    assert.ok(p.some((x) => /1605/.test(x)), JSON.stringify(p));
  });

  test('viaja en el XML cuando corresponde', () => {
    assert.match(armarCmp(base()), /<CanMisMonExt>S<\/CanMisMonExt>/);
    assert.doesNotMatch(armarCmp(solicitudE()), /CanMisMonExt/);
  });
});
