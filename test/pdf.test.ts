import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { limpiarNombre, nombreArchivoFactura } from '../src/pdf/nombre.ts';
import { payloadQr, textoQr } from '../src/pdf/qr.ts';
import { digitoVerificador, contenidoBarras, modulosItf } from '../src/pdf/barcode.ts';
import { datosDesdeRegistro, emisorDeRegistro } from '../src/pdf/desdeRegistro.ts';

describe('nombre de archivo', () => {
  test('saca acentos y diacriticos', () => {
    assert.equal(limpiarNombre('José Pérez'), 'Jose-Perez');
    assert.equal(limpiarNombre('Añoranzas Güemes'), 'Anoranzas-Guemes');
    assert.equal(limpiarNombre('Çedilla'), 'Cedilla');
  });

  test('borra comillas y apostrofes en vez de volverlos separador', () => {
    assert.equal(limpiarNombre("O'Brien"), 'OBrien');
    assert.equal(limpiarNombre('Ñandú’s Café'), 'Nandus-Cafe');
    assert.equal(limpiarNombre('Smith "Ltd"'), 'Smith-Ltd');
  });

  test('no deja espacios', () => {
    assert.equal(limpiarNombre('ACME  Inc'), 'ACME-Inc');
    assert.doesNotMatch(limpiarNombre('a b   c'), /\s/);
  });

  test('colapsa puntuacion y no deja guiones colgando', () => {
    assert.equal(limpiarNombre('Café S.A.'), 'Cafe-S-A');
    assert.equal(limpiarNombre('  --Hola--  '), 'Hola');
    assert.equal(limpiarNombre('++'), '');
  });

  test('conserva las mayusculas del original', () => {
    assert.equal(limpiarNombre('ACME Inc'), 'ACME-Inc');
  });

  test('recorta sin dejar el guion al final', () => {
    const largo = limpiarNombre('a'.repeat(50) + ' ' + 'b'.repeat(50), 51);
    assert.equal(largo.length, 50);
    assert.doesNotMatch(largo, /-$/);
  });

  test('arma el nombre completo con el formato pedido', () => {
    assert.equal(nombreArchivoFactura('20261006', 'ACME Inc'), 'Factura_20261006_ACME-Inc.pdf');
    assert.equal(nombreArchivoFactura('20261006', "Ñandú's Café S.A."), 'Factura_20261006_Nandus-Cafe-S-A.pdf');
  });

  test('un nombre que queda vacio no produce un archivo sin cliente', () => {
    assert.equal(nombreArchivoFactura('20261006', '///'), 'Factura_20261006_cliente.pdf');
  });

  test('el resultado es seguro como nombre de archivo', () => {
    for (const raro of ['../../etc/passwd', 'a/b\\c', 'nul<>:|?*', 'Ñ\u0000x']) {
      const n = nombreArchivoFactura('20261006', raro);
      assert.doesNotMatch(n.replace(/^Factura_\d{8}_/, '').replace(/\.pdf$/, ''), /[^A-Za-z0-9-]/, raro);
    }
  });
});

describe('codigo QR (RG 4892)', () => {
  // Ejemplo literal de la especificacion oficial de ARCA.
  const ejemplo = {
    fecha: '20201013',
    cuit: '30000000007',
    ptoVta: 10,
    tipoCmp: 1,
    nroCmp: 94,
    importe: 12100,
    moneda: 'DOL',
    ctz: 65,
    tipoDocRec: 80,
    nroDocRec: '20000000001',
    cae: '70417054367476',
  };

  test('reproduce el JSON del ejemplo de la especificacion', () => {
    assert.deepEqual(payloadQr(ejemplo), {
      ver: 1,
      fecha: '2020-10-13',
      cuit: 30000000007,
      ptoVta: 10,
      tipoCmp: 1,
      nroCmp: 94,
      importe: 12100,
      moneda: 'DOL',
      ctz: 65,
      tipoDocRec: 80,
      nroDocRec: 20000000001,
      tipoCodAut: 'E',
      codAut: 70417054367476,
    });
  });

  test('reproduce el base64 del ejemplo oficial', () => {
    const esperado =
      'eyJ2ZXIiOjEsImZlY2hhIjoiMjAyMC0xMC0xMyIsImN1aXQiOjMwMDAwMDAwMDA3LCJwdG9WdGEiOjEwLCJ0aXBvQ21wIjox' +
      'LCJucm9DbXAiOjk0LCJpbXBvcnRlIjoxMjEwMCwibW9uZWRhIjoiRE9MIiwiY3R6Ijo2NSwidGlwb0RvY1JlYyI6ODAsIm5y' +
      'b0RvY1JlYyI6MjAwMDAwMDAwMDEsInRpcG9Db2RBdXQiOiJFIiwiY29kQXV0Ijo3MDQxNzA1NDM2NzQ3Nn0=';
    const texto = textoQr(ejemplo);
    assert.equal(texto.split('?p=')[1], esperado);
  });

  test('la fecha va en RFC3339, no en el aaaammdd de los web services', () => {
    assert.equal(payloadQr(ejemplo)['fecha'], '2020-10-13');
  });

  test('los numericos van como numero, no como string', () => {
    const p = payloadQr(ejemplo);
    for (const k of ['cuit', 'ptoVta', 'tipoCmp', 'nroCmp', 'importe', 'ctz', 'nroDocRec', 'codAut']) {
      assert.equal(typeof p[k], 'number', `${k} deberia ser numerico`);
    }
    assert.equal(typeof p['moneda'], 'string');
    assert.equal(typeof p['tipoCodAut'], 'string');
  });

  test('omite el documento del receptor cuando no corresponde (factura E)', () => {
    const p = payloadQr({ ...ejemplo, tipoDocRec: undefined, nroDocRec: undefined });
    assert.ok(!('tipoDocRec' in p));
    assert.ok(!('nroDocRec' in p));
    assert.equal(p['codAut'], 70417054367476);
  });

  test('apunta a la URL de constatacion de ARCA', () => {
    assert.ok(textoQr(ejemplo).startsWith('https://www.arca.gob.ar/fe/qr/?p='));
  });

  test('el CAE de 14 digitos no pierde precision', () => {
    const p = payloadQr({ ...ejemplo, cae: '99999999999999' });
    assert.equal(p['codAut'], 99999999999999);
    assert.equal(String(p['codAut']).length, 14);
  });
});

describe('codigo de barras (RG 1702)', () => {
  test('el verificador completa al siguiente multiplo de 10', () => {
    // 1+1+1+1 en impares = 4, *3 = 12; pares 0 -> 12 -> faltan 8
    assert.equal(digitoVerificador('10101010'), 8);
    // Un total ya multiplo de 10 da verificador 0, no 10.
    assert.equal(digitoVerificador('0'.repeat(39)), 0);
  });

  test('arma 40 digitos', () => {
    const c = contenidoBarras({
      cuit: '20123456786', tipoCbte: 19, ptoVta: 3, cae: '70417054367476', caeVto: '20261016',
    });
    assert.equal(c.length, 40);
    assert.match(c, /^\d{40}$/);
    assert.ok(c.startsWith('20123456786' + '19' + '0003' + '70417054367476' + '20261016'));
  });

  test('el ultimo digito es el verificador de los 39 anteriores', () => {
    const c = contenidoBarras({
      cuit: '20123456786', tipoCbte: 1, ptoVta: 1, cae: '70417054367476', caeVto: '20261016',
    });
    assert.equal(Number(c[39]), digitoVerificador(c.slice(0, 39)));
  });

  test('rellena con ceros el tipo y el punto de venta', () => {
    const c = contenidoBarras({
      cuit: '20123456786', tipoCbte: 1, ptoVta: 7, cae: '1', caeVto: '20261016',
    });
    assert.ok(c.startsWith('2012345678601' + '0007'));
  });

  test('rechaza un CAE que no sea numerico', () => {
    assert.throws(
      () => contenidoBarras({ cuit: '20123456786', tipoCbte: 1, ptoVta: 1, cae: 'ABC', caeVto: '20261016' }),
      /solo admite digitos/,
    );
  });

  test('ITF necesita cantidad par de digitos', () => {
    assert.throws(() => modulosItf('123'), /cantidad par/);
  });

  test('ITF: guardas correctas y un modulo por cada digito del par', () => {
    const m = modulosItf('1234');
    // 4 de guarda inicial + 2 pares * 10 modulos + 3 de guarda final
    assert.equal(m.length, 4 + 20 + 3);
    assert.deepEqual(m.slice(0, 4), [
      { barra: true, ancho: false }, { barra: false, ancho: false },
      { barra: true, ancho: false }, { barra: false, ancho: false },
    ]);
    assert.deepEqual(m.slice(-3), [
      { barra: true, ancho: true }, { barra: false, ancho: false }, { barra: true, ancho: false },
    ]);
  });

  test('ITF intercala: el primero del par va en barras y el segundo en espacios', () => {
    // 1 = WNNNW en barras, 0 = NNWWN en espacios
    const m = modulosItf('10').slice(4, 14);
    assert.deepEqual(m.filter((x) => x.barra).map((x) => x.ancho), [true, false, false, false, true]);
    assert.deepEqual(m.filter((x) => !x.barra).map((x) => x.ancho), [false, false, true, true, false]);
  });

  test('cada digito aporta exactamente dos modulos anchos', () => {
    for (let d = 0; d <= 9; d++) {
      const m = modulosItf(`${d}${d}`).slice(4, 14);
      assert.equal(m.filter((x) => x.ancho).length, 4, `digito ${d}`);
    }
  });
});

describe('emisor impreso', () => {
  const config = {
    razonSocial: 'Perez Juan Carlos',
    cuit: '20123456786',
    domicilio: 'Calle Nueva 100 - Bariloche, Rio Negro, Argentina',
    condicionIva: 'IVA Responsable Inscripto',
    ingresosBrutos: '12345678',
    inicioActividades: '20200101',
  };

  test('usa el emisor congelado al emitir, no el de hoy', () => {
    // Una mudanza no puede cambiar el domicilio de un comprobante ya autorizado:
    // el dato se imprime pero no viaja a ARCA, asi que solo esta en el registro.
    const viejo = { ...config, domicilio: 'San Martin 500 - Bariloche, Rio Negro, Argentina' };
    const emisor = emisorDeRegistro({ emisor: viejo }, config);
    assert.equal(emisor.domicilio, 'San Martin 500 - Bariloche, Rio Negro, Argentina');
    assert.deepEqual(emisor, viejo);
  });

  test('cae a la configuracion actual si el comprobante es anterior al cambio', () => {
    const emisor = emisorDeRegistro({ emisor: undefined }, config);
    assert.equal(emisor.domicilio, config.domicilio);
    assert.equal(emisor.cuit, '20123456786');
  });

  test('no arrastra campos de mas de la configuracion', () => {
    const emisor = emisorDeRegistro({ emisor: undefined }, { ...config, dirPdf: '/tmp' } as typeof config);
    assert.deepEqual(Object.keys(emisor).sort(), [
      'condicionIva',
      'cuit',
      'domicilio',
      'ingresosBrutos',
      'inicioActividades',
      'razonSocial',
    ]);
  });
});

describe('identificacion del receptor en el QR', () => {
  const base = {
    id: 'produccion-19-5-1',
    entorno: 'produccion' as const,
    servicio: 'wsfex' as const,
    clienteId: 'acme-software',
    clienteNombre: 'Acme Software, LLC',
    cbteTipo: 19,
    cbteTipoNombre: 'Factura E (Exportacion)',
    ptoVta: 5,
    cbteNro: 1,
    fecha: '20261007',
    moneda: 'DOL',
    cotizacion: 1520,
    impTotal: 8730,
    resultado: 'A' as const,
    cae: '86406563694053',
    caeVto: '20261007',
    observaciones: [],
    errores: [],
    emitidoEn: '2026-10-07T13:13:00.000Z',
    response: {},
  };
  const emisor = {
    razonSocial: 'Perez Juan Carlos',
    cuit: '20123456786',
    domicilio: 'San Martin 500',
    condicionIva: 'IVA Responsable Inscripto',
    ingresosBrutos: '12345678',
    inicioActividades: '20200101',
  };
  const solicitud = {
    cliente: 'Acme Software, LLC',
    domicilioCliente: '100 Main Street, Springfield IL',
    cuitPaisCliente: '55000002126',
    idImpositivo: '26-2834834',
    dstCmp: 212,
    tipoExpo: 2,
    idiomaCbte: 2,
    impTotal: 8730,
    items: [],
  };

  test('la exportacion lleva el CUIT de pais con tipo 80, no el Id impositivo', () => {
    // Regresion: el QR salia sin tipoDocRec ni nroDocRec y el validador de ARCA
    // respondia "los datos que contiene el QR escaneado estan incompletos".
    // Verificado contra el QR de una factura E emitida por Comprobantes en Linea.
    const d = datosDesdeRegistro({ ...base, request: solicitud } as never, undefined, emisor);
    assert.deepEqual(d.receptor.docQr, { tipo: 80, nro: '55000002126' });
    assert.equal(d.receptor.nroDoc, '26-2834834', 'el impreso sigue mostrando el Id impositivo');
  });

  test('sin CUIT de pais no se inventa uno', () => {
    const sinCuit = { ...solicitud, cuitPaisCliente: undefined };
    const d = datosDesdeRegistro({ ...base, request: sinCuit } as never, undefined, emisor);
    assert.equal(d.receptor.docQr, undefined);
  });
});
